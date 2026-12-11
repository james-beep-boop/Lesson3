/**
 * When email last went out and last failed (issue 737): the adapter wrapper records each real send,
 * and Manage → System's Email row reads the two times. Nothing else is stored, so the row cannot
 * show a recipient address or an error message.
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

const ADDRESS = ['alice', 'school.example'].join('@')
const ERROR_TEXT = `550 mailbox unavailable for ${ADDRESS}`

/** A payload whose database records the SQL it is given and answers with `rows`. */
function fakePayload(execute: (query: SQL) => Promise<unknown> = async () => ({ rows: [] })) {
  const queries: string[] = []
  const payload = {
    db: {
      drizzle: {
        execute: vi.fn(async (query: SQL) => {
          queries.push(new PgDialect().sqlToQuery(query).sql)
          return execute(query)
        }),
      },
    },
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
  } as unknown as Payload
  return { payload, queries }
}

const message: SendEmailOptions = { to: ADDRESS, subject: 'Reset your password', html: '<p>x</p>' }

function adapterThat(send: () => Promise<unknown>) {
  return recordingEmailOutcomes(() => ({
    name: 'test',
    defaultFromAddress: 'no-reply@localhost',
    defaultFromName: 'Test',
    sendEmail: send,
  }))
}

describe('recordingEmailOutcomes', () => {
  it('records the send time when a send goes out, and passes the result through', async () => {
    const { payload, queries } = fakePayload()
    const adapter = adapterThat(async () => 'sent-id')({ payload })
    await expect(adapter.sendEmail(message)).resolves.toBe('sent-id')
    expect(queries).toEqual([expect.stringContaining('"email_last_sent_at" = now()')])
  })

  it('records the failure time when a send fails, and still throws the error', async () => {
    const { payload, queries } = fakePayload()
    const adapter = adapterThat(async () => {
      throw new Error(ERROR_TEXT)
    })({ payload })
    await expect(adapter.sendEmail(message)).rejects.toThrow(ERROR_TEXT)
    expect(queries).toEqual([expect.stringContaining('"email_last_failed_at" = now()')])
    // Only a time is stored: neither the recipient nor the error text reaches the database.
    expect(queries.join(' ')).not.toContain('alice')
    expect(queries.join(' ')).not.toContain('550')
  })

  it('never lets a failed record change what the send returns', async () => {
    const { payload } = fakePayload(async () => {
      throw new Error('database unavailable')
    })
    await expect(adapterThat(async () => 'ok')({ payload }).sendEmail(message)).resolves.toBe('ok')
    await expect(
      adapterThat(async () => {
        throw new Error(ERROR_TEXT)
      })({ payload }).sendEmail(message),
    ).rejects.toThrow(ERROR_TEXT)
    expect(payload.logger.warn).toHaveBeenCalledTimes(2)
  })
})

describe('readEmailOutcome', () => {
  it('returns both times as ISO strings', async () => {
    const { payload } = fakePayload(async () => ({
      rows: [
        {
          email_last_sent_at: new Date('2026-12-01T08:00:00Z'),
          email_last_failed_at: new Date('2026-12-02T09:30:00Z'),
        },
      ],
    }))
    expect(await readEmailOutcome(payload)).toEqual({
      lastSentAt: '2026-12-01T08:00:00.000Z',
      lastFailedAt: '2026-12-02T09:30:00.000Z',
    })
  })

  it('returns nulls when nothing has been recorded, and null when it cannot read', async () => {
    const empty = fakePayload(async () => ({
      rows: [{ email_last_sent_at: null, email_last_failed_at: null }],
    }))
    expect(await readEmailOutcome(empty.payload)).toEqual({ lastSentAt: null, lastFailedAt: null })
    const broken = fakePayload(async () => {
      throw new Error('relation does not exist')
    })
    expect(await readEmailOutcome(broken.payload)).toBeNull()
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

  const emailRow = async (outcome: Parameters<typeof collectSystemFacts>[0]) =>
    (await collectSystemFacts(outcome)).find((f) => f.key === 'email')!

  const EARLIER = '2026-12-01T08:00:00.000Z'
  const LATER = '2026-12-03T14:15:00.000Z'

  it.each([
    ['no record at all', null],
    ['no email sent or failed yet', { lastSentAt: null, lastFailedAt: null }],
    ['only successful sends', { lastSentAt: LATER, lastFailedAt: null }],
    ['a send that went out after the last failure', { lastSentAt: LATER, lastFailedAt: EARLIER }],
  ])('reads Ready with %s', async (_, outcome) => {
    const row = await emailRow(outcome)
    expect(row.status).toBe('ok')
    expect(row.value).toBe('Ready')
    expect(row.detail).toBeUndefined()
  })

  it.each([
    ['a failure and no success', { lastSentAt: null, lastFailedAt: LATER }],
    ['a failure newer than the last success', { lastSentAt: EARLIER, lastFailedAt: LATER }],
  ])('needs attention with %s, and says when it failed', async (_, outcome) => {
    const row = await emailRow(outcome)
    expect(row.status).toBe('attention')
    expect(row.value).not.toBe('Ready')
    expect(row.detail).toEqual([
      'Email last failed ',
      { at: LATER },
      expect.stringContaining('approve accounts in Users'),
    ])
  })

  it('stays Not set up when SMTP is not configured, whatever was recorded before', async () => {
    delete process.env.SMTP_HOST
    const row = await emailRow({ lastSentAt: null, lastFailedAt: LATER })
    expect(row.status).toBe('off')
  })

  it('never shows a recipient address or an error message', async () => {
    // End to end: a send to an address fails with an error quoting it; the row is built from what
    // was recorded.
    let failedAt: Date | null = null
    const { payload } = fakePayload(async (query) => {
      if (new PgDialect().sqlToQuery(query).sql.startsWith('UPDATE')) failedAt = new Date(LATER)
      return { rows: [{ email_last_sent_at: EARLIER, email_last_failed_at: failedAt }] }
    })
    await adapterThat(async () => {
      throw new Error(ERROR_TEXT)
    })({ payload })
      .sendEmail(message)
      .catch(() => undefined)
    const row = await emailRow(await readEmailOutcome(payload))
    expect(row.status).toBe('attention')
    const shown = JSON.stringify(row)
    expect(shown).not.toContain('@')
    expect(shown).not.toContain('alice')
    expect(shown).not.toContain('550')
    expect(shown).not.toMatch(/mailbox|error/i)
  })
})
