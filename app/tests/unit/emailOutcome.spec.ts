/**
 * Whether email is getting through (issue 737): the adapter wrapper records each real send, and
 * Manage → System's Email row reads the result. Only a flag and a time are stored, so the row cannot
 * show a recipient address or an error message. The database-backed half, including a settings Save
 * during an outage, is `tests/int/emailOutcome.int.spec.ts`.
 */
import type { Payload, SendEmailOptions } from 'payload'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/generator/artifactCache', () => ({
  artifactCacheUsage: async () => ({ usedBytes: 0, maxBytes: 1 }),
  hasPrewarmSkippedForCapacity: () => false,
}))

const { readEmailOutcome, recordingEmailOutcomes } = await import('@/lib/emailOutcome')
const { collectSystemFacts } = await import('@/lib/systemFacts')
const { SystemSettings } = await import('@/globals/SystemSettings')

const ADDRESS = ['alice', 'school.example'].join('@')
const ERROR_TEXT = `550 mailbox unavailable for ${ADDRESS}`

/**
 * A stand-in for the `email_outcome` row that applies the two writes the way Postgres would, with a
 * clock the test controls, so the order of sends can be checked separately from the clock.
 */
function fakeDatabase(clock: () => string, fail = false) {
  let row: { failing: boolean; last_failed_at: string } | null = null
  const queries: string[] = []
  const payload = {
    db: {
      drizzle: {
        execute: vi.fn(async (query: SQL) => {
          const text = new PgDialect().sqlToQuery(query).sql
          queries.push(text)
          if (fail) throw new Error('database unavailable')
          if (text.startsWith('INSERT')) row = { failing: true, last_failed_at: clock() }
          else if (text.startsWith('UPDATE') && row?.failing) row.failing = false
          return { rows: row && text.startsWith('SELECT') ? [{ ...row }] : [] }
        }),
      },
    },
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  } as unknown as Payload
  return { payload, queries }
}

const message: SendEmailOptions = { to: ADDRESS, subject: 'Reset your password', html: '<p>x</p>' }

const adapter = (payload: Payload) =>
  recordingEmailOutcomes(() => ({
    name: 'test',
    defaultFromAddress: 'no-reply@localhost',
    defaultFromName: 'Test',
    sendEmail: async (m: SendEmailOptions) => {
      if (m.subject === 'fail') throw new Error(ERROR_TEXT)
      return 'sent-id'
    },
  }))({ payload })

const send = (payload: Payload, outcome: 'sent' | 'failed') =>
  adapter(payload)
    .sendEmail({ ...message, subject: outcome === 'failed' ? 'fail' : message.subject })
    .catch(() => undefined)

describe('recordingEmailOutcomes', () => {
  it('passes a send result through, and clears the failing flag', async () => {
    const { payload, queries } = fakeDatabase(() => '2026-12-01T08:00:00.000Z')
    await expect(adapter(payload).sendEmail(message)).resolves.toBe('sent-id')
    expect(queries).toEqual([
      expect.stringMatching(/^UPDATE "email_outcome" SET "failing" = false WHERE "failing"/),
    ])
  })

  it('records a failure, and still throws the send error', async () => {
    const { payload, queries } = fakeDatabase(() => '2026-12-01T08:00:00.000Z')
    await expect(adapter(payload).sendEmail({ ...message, subject: 'fail' })).rejects.toThrow(
      ERROR_TEXT,
    )
    expect(queries).toEqual([expect.stringMatching(/^INSERT INTO "email_outcome"/)])
    // Only a flag and a time are stored: neither the recipient nor the error reaches the database.
    expect(queries.join(' ')).not.toContain('alice')
    expect(queries.join(' ')).not.toContain('550')
  })

  it('never lets a failed record change what the send returns', async () => {
    const { payload } = fakeDatabase(() => '', true)
    await expect(adapter(payload).sendEmail(message)).resolves.toBe('sent-id')
    await expect(adapter(payload).sendEmail({ ...message, subject: 'fail' })).rejects.toThrow(
      ERROR_TEXT,
    )
    expect(payload.logger.warn).toHaveBeenCalledTimes(2)
  })
})

describe('readEmailOutcome', () => {
  it('reads the flag and the failure time as an ISO string', async () => {
    const payload = {
      db: {
        drizzle: {
          execute: async () => ({
            rows: [{ failing: true, last_failed_at: new Date('2026-12-02T09:30:00Z') }],
          }),
        },
      },
      logger: { warn: vi.fn() },
    } as unknown as Payload
    expect(await readEmailOutcome(payload)).toEqual({
      failing: true,
      lastFailedAt: '2026-12-02T09:30:00.000Z',
    })
  })

  it('returns null when nothing is recorded or it cannot read', async () => {
    expect(await readEmailOutcome(fakeDatabase(() => '').payload)).toBeNull()
    expect(await readEmailOutcome(fakeDatabase(() => '', true).payload)).toBeNull()
  })
})

describe('the Email row in Manage → System', () => {
  let savedSmtp: string | undefined
  beforeEach(() => {
    savedSmtp = process.env.SMTP_HOST
    process.env.SMTP_HOST = 'smtp.example.org'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok')),
    )
  })
  afterEach(() => {
    if (savedSmtp === undefined) delete process.env.SMTP_HOST
    else process.env.SMTP_HOST = savedSmtp
    vi.unstubAllGlobals()
  })

  const rowFor = async (payload: Payload) =>
    (await collectSystemFacts(await readEmailOutcome(payload))).find((f) => f.key === 'email')!

  const T1 = '2026-12-01T08:00:00.000Z'
  const T2 = '2026-12-03T14:15:00.000Z'
  const T3 = '2026-12-05T10:00:00.000Z'

  /**
   * Each case is a sequence of sends and the clock reading at each one. The row follows the ORDER of
   * the sends, never the clock: a server whose clock is corrected backwards after a failure must
   * still go back to Ready when the next send goes out.
   */
  it.each<[string, ['sent' | 'failed', string][], 'ok' | 'attention', string | null]>([
    ['no email sent yet', [], 'ok', null],
    [
      'only successful sends',
      [
        ['sent', T1],
        ['sent', T2],
      ],
      'ok',
      null,
    ],
    ['a failure and no success', [['failed', T2]], 'attention', T2],
    [
      'a failure after a success',
      [
        ['sent', T1],
        ['failed', T2],
      ],
      'attention',
      T2,
    ],
    [
      'a success after the failure',
      [
        ['failed', T1],
        ['sent', T2],
      ],
      'ok',
      null,
    ],
    [
      'a success after the failure, clock set back',
      [
        ['failed', T3],
        ['sent', T1],
      ],
      'ok',
      null,
    ],
    [
      'failed again after recovering',
      [
        ['failed', T1],
        ['sent', T2],
        ['failed', T3],
      ],
      'attention',
      T3,
    ],
    [
      'two failures, the newest shown',
      [
        ['failed', T1],
        ['failed', T2],
      ],
      'attention',
      T2,
    ],
  ])('%s', async (_, sends, status, failedAt) => {
    let now = ''
    const { payload } = fakeDatabase(() => now)
    for (const [outcome, at] of sends) {
      now = at
      await send(payload, outcome)
    }
    const row = await rowFor(payload)
    expect(row.status).toBe(status)
    if (failedAt) {
      expect(row.value).not.toBe('Ready')
      expect(row.detail).toEqual([
        'Email last failed ',
        { at: failedAt },
        expect.stringContaining('approve accounts in Users'),
      ])
    } else {
      expect(row.value).toBe('Ready')
      expect(row.detail).toBeUndefined()
    }
  })

  it('stays Not set up when SMTP is not configured, whatever was recorded before', async () => {
    delete process.env.SMTP_HOST
    const row = (await collectSystemFacts({ failing: true, lastFailedAt: T2 })).find(
      (f) => f.key === 'email',
    )!
    expect(row.status).toBe('off')
  })

  it('never shows a recipient address or an error message', async () => {
    const { payload } = fakeDatabase(() => T2)
    await send(payload, 'failed')
    const row = await rowFor(payload)
    expect(row.status).toBe('attention')
    const shown = JSON.stringify(row)
    expect(shown).not.toContain('@')
    expect(shown).not.toContain('alice')
    expect(shown).not.toContain('550')
    expect(shown).not.toMatch(/mailbox|error/i)
  })
})

/**
 * A settings Save writes every column of the `system-settings` global back from the copy it read,
 * so the outcome must not live there: a Save during an outage would put back "not failing".
 */
it('keeps the outcome out of the system-settings global', () => {
  const names = JSON.stringify(SystemSettings.fields)
  expect(names).not.toMatch(/email(Last|Outcome|Failing)/i)
})
