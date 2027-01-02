/**
 * Manage → System → Backups (design A2–A5): the statements, derived from records, settings and a clock.
 *
 * ⚑ EACH STATEMENT CLAIMS ONLY WHAT THE RECORDS SHOW. The cases below walk every state of every
 * statement, the version-1 transition, a history shorter than the week it describes, and freshness
 * judged by `coversUntil` rather than upload time — the gates the design lists for this PR. The last
 * group pins the readers: a wedged mount, a malformed or oversized file, and a file naming another
 * stream are never evidence.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { BackupInputs, BackupStatement, StreamRecord } from '@/lib/backupStatus'

const fileMock = vi.hoisted(() => ({ open: vi.fn() }))
const hostUptime = vi.hoisted(() => vi.fn<() => number>(() => 7200))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  uptime: hostUptime,
}))
vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('fs/promises')>('fs/promises')
  return { ...actual, open: fileMock.open }
})

const {
  ago,
  collectBackupStatus,
  collectBackupEvidence,
  deriveBackupStatus,
  isRestoreJournal,
  parseAgreement,
} = await import('@/lib/backupStatus')
const { formatKenyaDateTime } = await import('@/lib/formatDate')

const NOW = new Date('2026-10-21T12:00:00Z')
const hoursAgo = (h: number) =>
  new Date(NOW.getTime() - h * 3_600_000).toISOString().replace('.000Z', 'Z')
const daysAgo = (d: number) => hoursAgo(d * 24)

const record = (
  stream: StreamRecord['stream'],
  over: Partial<StreamRecord> = {},
): StreamRecord => ({
  version: 2,
  stream,
  recordingSince: daysAgo(30),
  lastSuccess: null,
  lastAttempt: over.lastSuccess
    ? { outcome: 'success', at: over.lastSuccess.completedAt, seq: over.lastSuccess.seq }
    : null,
  history: [],
  ...over,
})
const success = (coversUntil: string, completedAt = coversUntil) => ({
  coversUntil,
  completedAt,
  filename: 'lesson3-20261021T020000Z.dump.age',
  encryptedBytes: 7_340_032,
  destination: 'drive:lesson3-backups',
})

const derive = (over: Partial<BackupInputs> = {}) =>
  deriveBackupStatus({ records: [], legacy: null, journal: null, settings: {}, now: NOW, ...over })
const statement = (over: Partial<BackupInputs>, key: BackupStatement['key']): BackupStatement => {
  const found = derive(over).statements.find((s) => s.key === key)
  if (!found) throw new Error(`no ${key} statement`)
  return found
}
const flat = (s: BackupStatement) =>
  [...s.value, ...(s.detail ?? [])].map((p) => (typeof p === 'string' ? p : `<${p.at}>`)).join('')

describe('a server with no records at all', () => {
  const statements = derive().statements
  it('says what is and is not known, statement by statement', () => {
    expect(statements.map((s) => [s.key, s.state, flat(s)])).toEqual([
      ['freshness', 'unknown', 'No backup recorded on this server yet'],
      ['routine', 'unknown', 'Unknown — history incomplete'],
      ['lastAttempt', 'unknown', 'No backup attempt recorded'],
      ['recoveryTime', 'attention', 'Not agreed'],
      ['fullRecovery', 'attention', expect.stringContaining('Not yet tested')],
      ['contact', 'attention', 'Not recorded'],
      ['recoveryKey', 'attention', expect.stringContaining('Recovery needs ARES')],
    ])
  })
})

describe('Backup up to date', () => {
  const daily = (covers: string, completed?: string) =>
    record('daily', { lastSuccess: success(covers, completed), history: [covers] })

  it('reads the version-1 record as history incomplete, never as up to date', () => {
    const s = statement(
      {
        legacy: {
          version: 1,
          completedAt: hoursAgo(2),
          stream: 'daily',
          destination: 'drive:x',
          filename: 'f',
          encryptedBytes: 1,
        },
      },
      'freshness',
    )
    expect(s.state).toBe('unknown')
    expect(flat(s)).toContain('Unknown — history incomplete')
  })

  it('does not count a pre-update snapshot as a routine backup', () => {
    // Records have run for 30 days and none was routine: that is a finding, not missing history.
    const s = statement(
      { records: [record('premigrate', { lastSuccess: success(hoursAgo(1)) })] },
      'freshness',
    )
    expect(s).toMatchObject({ state: 'attention', value: ['No recent routine backup recorded'] })
    // ⚑ The design forbids "only pre-update snapshots" as a reading; the line says what to check.
    expect(flat(s)).not.toMatch(/before updates/)
  })

  /**
   * ⚑ REVIEW 2026-10-21. The first new-format record after an update is often the update's own
   * snapshot, while routine backups are still described only by the older file. The panel said routine
   * backups needed setting up — a claim the records could not support.
   */
  it('keeps "history incomplete" when the first new record is a pre-update snapshot', () => {
    const legacyDaily = {
      version: 1 as const,
      completedAt: hoursAgo(20),
      stream: 'daily' as const,
      destination: 'drive:x',
      filename: 'f',
      encryptedBytes: 1,
    }
    const s = statement(
      {
        records: [
          record('premigrate', { recordingSince: hoursAgo(1), lastSuccess: success(hoursAgo(1)) }),
        ],
        legacy: legacyDaily,
      },
      'freshness',
    )
    expect(s).toMatchObject({ state: 'unknown', value: ['Unknown — history incomplete'] })
  })

  it('stops letting the older file hide a missing routine backup once the window has passed', () => {
    const legacyDaily = {
      version: 1 as const,
      completedAt: daysAgo(31),
      stream: 'daily' as const,
      destination: 'drive:x',
      filename: 'f',
      encryptedBytes: 1,
    }
    const s = statement(
      {
        records: [
          record('premigrate', { recordingSince: daysAgo(30), lastSuccess: success(daysAgo(30)) }),
        ],
        legacy: legacyDaily,
        settings: { maxDataLoss: '1d' },
      },
      'freshness',
    )
    expect(s).toMatchObject({ state: 'attention', value: ['No recent routine backup recorded'] })
  })

  it('keeps "history incomplete" while records are younger than the period judged', () => {
    const young = { recordingSince: hoursAgo(5), lastSuccess: success(hoursAgo(5)) }
    expect(statement({ records: [record('premigrate', young)] }, 'freshness').value).toEqual([
      'Unknown — history incomplete',
    ])
    // With an agreed limit of 2 hours, five hours of records with no routine backup is a finding.
    expect(
      statement(
        { records: [record('premigrate', young)], settings: { maxDataLoss: '2h' } },
        'freshness',
      ).value,
    ).toEqual(['No recent routine backup recorded'])
  })

  describe.each([
    {
      kind: 'disk',
      defaultDays: 7,
      detail: 'Default backup limit: 1 week.',
      next: 'Ask your technician to check.',
    },
    {
      kind: 'usb',
      defaultDays: 30,
      detail: 'USB reminder limit: 30 days.',
      next: 'Plug in the backup drive.',
    },
  ] as const)('$kind backup age', ({ kind, defaultDays, detail, next }) => {
    const freshness = (days: number, hostUptimeSeconds?: number, raw?: string) =>
      statement(
        {
          records: [daily(daysAgo(days))],
          settings: {
            destinationKind: kind,
            ...(kind === 'usb' ? { usbMaxAge: raw } : { maxDataLoss: raw }),
          },
          hostUptimeSeconds,
        },
        'freshness',
      )

    it('uses the default limit when unset or blank', () => {
      for (const raw of [undefined, ' ']) {
        const s = freshness(defaultDays, 7140, raw)
        expect(s.state).toBe('ok')
        expect(flat(s)).toContain(detail)
        expect(freshness(defaultDays + 1, 7200, raw).state).toBe('attention')
      }
    })

    it('uses the configured limit when set', () => {
      const s = freshness(1, 7200, '1d')
      expect(s.state).toBe('ok')
      expect(flat(s)).toContain(
        kind === 'usb'
          ? 'USB reminder limit: 1 day.'
          : 'Agreed limit: no more than 1 day of work lost.',
      )
      expect(freshness(2, 7200, '1d').state).toBe('attention')
    })

    it('keeps an unreadable limit visible soon after startup', () => {
      expect(freshness(37, 7140, 'a week')).toMatchObject({
        state: 'attention',
        value: ['Backup limit not understood'],
      })
    })

    it('shows the newest backup and waits at 1 hour 59 minutes', () => {
      expect(freshness(37, 7140)).toMatchObject({
        state: 'unknown',
        value: [
          'The server has just been switched on. The next backup will run soon. Newest backup: ',
          { at: daysAgo(37) },
          '.',
        ],
      })
    })

    it.each([7200, undefined, NaN, -1])('shows overdue when uptime is %s', (seconds) => {
      expect(freshness(37, seconds)).toMatchObject({
        state: 'attention',
        value: [`Overdue — the newest daily backup is 37 days old. ${next}`],
      })
    })
  })

  it('judges freshness by coversUntil, not by when the upload finished', () => {
    // An old dump uploaded an hour ago is still old data.
    const s = statement(
      { records: [daily(daysAgo(10), hoursAgo(1))], settings: { maxDataLoss: '1w' } },
      'freshness',
    )
    expect(s.state).toBe('attention')
    expect(flat(s)).toContain('the newest daily backup is 10 days old')
  })

  it('takes the newest of the routine streams', () => {
    const s = statement(
      {
        records: [daily(daysAgo(5)), record('weekly', { history: [hoursAgo(3)] })],
        settings: { maxDataLoss: '1d' },
      },
      'freshness',
    )
    expect(s.state).toBe('ok')
  })

  it('refuses a limit it cannot read rather than guessing one', () => {
    const s = statement(
      { records: [daily(hoursAgo(1))], settings: { maxDataLoss: 'a week' } },
      'freshness',
    )
    expect(s.value).toEqual(['Backup limit not understood'])
    expect(flat(s)).toContain('“a week”')
  })
})

describe('Routine backups', () => {
  const dailyHistory = (days: number[], since = daysAgo(30)) =>
    record('daily', { recordingSince: since, history: days.map((d) => hoursAgo(d * 24 + 2)) })

  it('shows when records started until a full week has been recorded', () => {
    const s = statement({ records: [dailyHistory([0, 1, 2], daysAgo(3))] }, 'routine')
    expect(s.state).toBe('unknown')
    expect(s.value).toEqual([
      'Started ',
      { at: daysAgo(3), dayOnly: true },
      '. The first week is not finished yet.',
    ])
  })

  it('counts the days that actually had one', () => {
    expect(statement({ records: [dailyHistory([0, 1, 2, 3, 4, 5, 6])] }, 'routine').value).toEqual([
      'Recorded on 7 of the last 7 days · daily backups',
    ])
    expect(statement({ records: [dailyHistory([0, 2, 4, 6])] }, 'routine').value).toEqual([
      'Recorded on 4 of the last 7 days · daily backups',
    ])
  })

  it('names every routine kind that ran in the week, and no others', () => {
    const weekly = record('weekly', { history: [hoursAgo(24)] })
    const monthly = record('monthly', { history: [daysAgo(20)] })
    expect(statement({ records: [dailyHistory([0]), weekly, monthly] }, 'routine').value).toEqual([
      'Recorded on 2 of the last 7 days · daily and weekly backups',
    ])
  })

  it.each(['disk', 'usb'] as const)('waits two hours for the next %s routine backup', (kind) => {
    const input = { records: [dailyHistory([10, 11])], settings: { destinationKind: kind } }
    expect(statement({ ...input, hostUptimeSeconds: 7140 }, 'routine')).toMatchObject({
      state: 'unknown',
      value: ['Waiting for the next backup'],
    })
    expect(statement({ ...input, hostUptimeSeconds: 7200 }, 'routine')).toMatchObject({
      state: 'attention',
      value: ['No recent routine backup recorded'],
    })
  })
})

describe('Last attempt', () => {
  it('shows a failed attempt right away, even while an old backup has startup grace', () => {
    const input = {
      records: [
        record('daily', {
          lastSuccess: success(daysAgo(37)),
          lastAttempt: {
            outcome: 'failure',
            seq: 2,
            at: hoursAgo(1),
            stage: 'upload',
            reason: 'Write failed',
          },
        }),
      ],
      hostUptimeSeconds: 7140,
    } satisfies Partial<BackupInputs>
    expect(statement(input, 'freshness').state).toBe('unknown')
    expect(statement(input, 'lastAttempt')).toMatchObject({
      state: 'failed',
      value: ['Failed ', { at: hoursAgo(1) }, expect.any(String)],
    })
  })

  it('reports success when the newest event is a success', () => {
    const s = statement(
      {
        records: [
          record('daily', {
            lastSuccess: success(hoursAgo(2)),
          }),
        ],
      },
      'lastAttempt',
    )
    expect(s).toMatchObject({
      state: 'ok',
      value: ['Succeeded ', { at: hoursAgo(2) }, ' · daily backup'],
    })
  })

  /**
   * ⚑ THE DUET CASE (2026-12-22): an administrator saw "work up to 13:00" and a later "23:00 success"
   * and could not tell why they differed. The 23:00 one was a pre-update backup. Each line must name its
   * own kind, so the two can be told apart on the same page.
   */
  it('names both kinds when a newer pre-update success sits beside an older daily record', () => {
    const records = [
      record('daily', { lastSuccess: success(hoursAgo(11)), history: [hoursAgo(11)] }),
      record('premigrate', { lastSuccess: success(hoursAgo(1)) }),
    ]
    expect(statement({ records }, 'lastAttempt')).toMatchObject({
      value: [
        'Succeeded ',
        { at: hoursAgo(1) },
        ' · pre-update backup (made before installing an update)',
      ],
    })
    // Freshness counts only routine backups, so the pre-update success does not stand in for the daily.
    expect(statement({ records, settings: { maxDataLoss: '1d' } }, 'freshness')).toMatchObject({
      state: 'ok',
      value: ['Daily backup · covers work up to ', { at: hoursAgo(11) }],
    })
  })

  it('names an unplugged drive, and says what to do about it', () => {
    const s = statement(
      {
        settings: { destination: '/media/lesson3-backup' },
        records: [
          record('daily', {
            lastSuccess: success(daysAgo(3)),
            lastAttempt: {
              outcome: 'failure',
              at: hoursAgo(10),
              stage: 'destination',
              reason: 'no sentinel',
            },
          }),
        ],
      },
      'lastAttempt',
    )
    expect(s.state).toBe('failed')
    expect(s.value).toEqual([
      'Failed ',
      { at: hoursAgo(10) },
      ' · daily backup: the backup drive is not connected',
    ])
    expect(flat(s)).toContain(
      "Connect the school's backup drive and run the backup. Then take the drive away from the server.",
    )
  })

  it('names the kind on the failure, not only on a success', () => {
    const s = statement(
      {
        records: [
          record('premigrate', {
            lastAttempt: { outcome: 'failure', at: hoursAgo(1), stage: 'dump', reason: 'x' },
          }),
        ],
      },
      'lastAttempt',
    )
    expect(flat(s)).toContain(
      `Failed <${hoursAgo(1)}> · pre-update backup (made before installing an update): the database could not be read`,
    )
  })

  it('words a cloud failure as a cloud failure', () => {
    const s = statement(
      {
        settings: { destination: 'drive:lesson3-backups' },
        records: [
          record('weekly', {
            lastAttempt: { outcome: 'failure', at: hoursAgo(1), stage: 'upload', reason: 'quota' },
          }),
        ],
      },
      'lastAttempt',
    )
    expect(flat(s)).toContain('the backup could not be sent')
    expect(flat(s)).not.toContain('drive away')
  })

  /**
   * ⚑ REVIEW 2026-10-21: whole-second times tie. A success and a later failure in the same second read
   * as "Succeeded"; the attempt number now orders them, and a tie without one goes to the failure.
   */
  it('orders same-second attempts across streams by sequence', () => {
    const at = hoursAgo(1)
    const result = statement(
      {
        records: [
          record('daily', { lastAttempt: { at, seq: 4, outcome: 'success' } }),
          record('weekly', {
            lastAttempt: { at, seq: 5, outcome: 'failure', stage: 'upload', reason: 'quota' },
          }),
        ],
      },
      'lastAttempt',
    )
    expect(result.state).toBe('failed')
  })

  it('lets the attempt number override clock order across streams', () => {
    const s = statement(
      {
        records: [
          record('daily', { lastSuccess: { ...success(hoursAgo(1)), seq: 7 } }),
          record('weekly', {
            lastAttempt: {
              outcome: 'failure',
              at: hoursAgo(2),
              seq: 8,
              stage: 'dump',
              reason: 'x',
            },
          }),
        ],
      },
      'lastAttempt',
    )
    expect(s.state).toBe('failed')
  })

  it('looks across every stream, pre-update snapshots included', () => {
    const s = statement(
      {
        records: [
          record('daily', { lastSuccess: success(daysAgo(1)) }),
          record('premigrate', {
            lastAttempt: { outcome: 'failure', at: hoursAgo(1), stage: 'dump', reason: 'x' },
          }),
        ],
      },
      'lastAttempt',
    )
    expect(flat(s)).toContain('the database could not be read')
  })
})

describe('the agreement and who recovers', () => {
  it('shows an agreed recovery time, and "Not agreed" without one', () => {
    expect(statement({ settings: { recoveryTarget: '2d' } }, 'recoveryTime')).toMatchObject({
      state: 'ok',
      value: ['Service back within 2 days'],
    })
    expect(statement({ settings: { recoveryTarget: '' } }, 'recoveryTime').value).toEqual([
      'Not agreed',
    ])
    expect(statement({ settings: { recoveryTarget: '48' } }, 'recoveryTime').value).toEqual([
      'Not understood',
    ])
  })

  it('shows the recovery contact as recorded, not verified', () => {
    expect(
      statement({ settings: { recoveryContact: 'J. Example, +1 555 0100' } }, 'contact'),
    ).toMatchObject({ state: 'ok', value: ['Recorded as: J. Example, +1 555 0100'] })
  })

  it('keeps the two key states the Guide branches on, plus where the key is kept', () => {
    const school = statement(
      { settings: { schoolRecipient: 'age1school', keyHeldBy: 'the head teacher’s safe' } },
      'recoveryKey',
    )
    expect(school).toMatchObject({ state: 'ok', value: ['School recovery key configured'] })
    expect(flat(school)).toContain('Recorded as kept in: the head teacher’s safe')
    expect(flat(school)).toContain('before this key was configured')

    const unrecorded = statement({ settings: { schoolRecipient: 'age1school' } }, 'recoveryKey')
    expect(unrecorded.state).toBe('attention')

    const ares = statement({ settings: { keyHeldBy: 'a password manager' } }, 'recoveryKey')
    expect(ares.value).toEqual(['Recovery needs ARES'])
    expect(flat(ares)).toContain('Recorded as kept in: a password manager')
  })

  it('says full recovery is not yet tested, whatever else is true', () => {
    const everythingFine = derive({
      records: [record('daily', { lastSuccess: success(hoursAgo(1)), history: [hoursAgo(1)] })],
      settings: { maxDataLoss: '1d', recoveryTarget: '1d', recoveryContact: 'x', keyHeldBy: 'y' },
    })
    expect(everythingFine.statements.find((s) => s.key === 'fullRecovery')).toMatchObject({
      state: 'attention',
      value: ['Not yet tested'],
    })
  })
})

describe('a restore in progress', () => {
  const journal = (state: string) => ({
    state,
    backupDate: '2026-10-20',
    startedAt: hoursAgo(2),
    updatedAt: hoursAgo(1),
  })
  const restore = (state: string) =>
    derive({ journal: journal(state) as never }).statements[0] as BackupStatement

  it('comes first, and says a provisional restore can still be undone at a cost', () => {
    const s = restore('provisional')
    expect(s).toMatchObject({ key: 'restore', state: 'attention' })
    expect(flat(s)).toContain('Restored from the backup of 2026-10-20 — provisional')
    expect(flat(s)).toContain('Work saved now would be lost if it is undone.')
  })

  it.each([
    ['checked', 'Preparing a restore', 'attention'],
    ['writers-stopped', 'Replacing the database', 'attention'],
    ['live-check-failed', 'its check failed', 'failed'],
    ['accepted', 'confirmed', 'ok'],
    ['undo-backed-up', 'Undoing the restore', 'attention'],
    ['undone', 'was undone', 'ok'],
  ])('describes %s', (state, words, expected) => {
    const s = restore(state)
    expect(flat(s)).toContain(words)
    expect(s.state).toBe(expected)
  })

  it('says a go-back cannot be undone, and never offers the undo a confirmed restore has', () => {
    const s = derive({ journal: { ...journal('accepted'), goBack: '1' } as never })
      .statements[0] as BackupStatement
    expect(s).toMatchObject({ key: 'restore', state: 'ok' })
    expect(flat(s)).toContain('Went back to the version from before the last update')
    expect(flat(s)).toContain('this cannot be undone')
    expect(flat(s)).not.toMatch(/can still be undone|Restored from/)
  })

  it('tells the operator to call ARES, never to undo, when a go-back fails its check after starting', () => {
    const s = derive({ journal: { ...journal('live-check-failed'), goBack: '1' } as never })
      .statements[0] as BackupStatement
    expect(s).toMatchObject({ key: 'restore', state: 'failed' })
    expect(flat(s)).toContain('its check failed after starting')
    expect(flat(s)).toContain('Call ARES.')
    expect(flat(s)).toContain('this cannot be undone')
    expect(flat(s)).not.toMatch(/should undo|undoing it|Restored from/)
  })

  it('reads the go-back mark restore-db.sh writes, and refuses any other value', () => {
    expect(isRestoreJournal({ ...journal('accepted'), goBack: '1' })).toBe(true)
    expect(isRestoreJournal({ ...journal('accepted'), goBack: '' })).toBe(true)
    expect(isRestoreJournal({ ...journal('accepted'), goBack: 'yes' })).toBe(false)
  })

  it('shows nothing about restores when none is open', () => {
    expect(derive().statements.some((s) => s.key === 'restore')).toBe(false)
  })
})

describe('the wording rule', () => {
  it('never says protected or recoverable, in any state', () => {
    const variants: Partial<BackupInputs>[] = [
      {},
      { records: [record('daily', { lastSuccess: success(hoursAgo(1)), history: [hoursAgo(1)] })] },
      {
        records: [
          record('daily', {
            lastAttempt: { outcome: 'failure', at: hoursAgo(1), stage: 'lock', reason: '' },
          }),
        ],
        settings: { maxDataLoss: '1d', recoveryTarget: '2d', schoolRecipient: 'age1x' },
        journal: {
          state: 'provisional',
          backupDate: '2026-10-20',
          startedAt: hoursAgo(2),
          updatedAt: hoursAgo(1),
        },
      },
    ]
    for (const v of variants) {
      for (const s of derive(v).statements) {
        expect(flat(s)).not.toMatch(/protected|recoverable/i)
      }
    }
  })
})

describe('technical details', () => {
  it('give the operator the destination, each stream in Kenya time, the failure reason and the key', () => {
    const rows = derive({
      settings: { destination: '/media/usb/lesson3', schoolRecipient: 'age1' + 'q'.repeat(58) },
      records: [
        record('daily', {
          lastSuccess: success('2026-10-20T02:00:00Z', '2026-10-20T02:01:30Z'),
          lastAttempt: {
            outcome: 'failure',
            at: '2026-10-21T02:00:00Z',
            stage: 'destination',
            reason: 'no sentinel',
          },
        }),
      ],
    }).technical
    const text = rows.map((r) => `${r.label}: ${r.value}`).join('\n')
    expect(text).toContain('A removable drive: /media/usb/lesson3')
    expect(text).toContain(
      'daily: last success: holds work up to 20 Oct 2026, 05:00:00 (Kenya time)',
    )
    expect(text).toContain(
      'daily: last attempt: 21 Oct 2026, 05:00:00 (Kenya time): failure at destination: no sentinel',
    )
    expect(text).toContain('age1qqqqqq…qqqqqq')
  })
})

describe('small parts', () => {
  it('parses agreements strictly', () => {
    expect(parseAgreement('12h')).toEqual({ kind: 'set', ms: 43_200_000, words: '12 hours' })
    expect(parseAgreement('1w')).toEqual({ kind: 'set', ms: 604_800_000, words: '1 week' })
    expect(parseAgreement(undefined)).toEqual({ kind: 'unset' })
    expect(parseAgreement('0d')).toEqual({ kind: 'invalid', raw: '0d' })
    expect(parseAgreement('1.5d')).toEqual({ kind: 'invalid', raw: '1.5d' })
  })

  it('gives relative ages that do not depend on a time zone', () => {
    expect(ago(hoursAgo(0.5), NOW)).toBe('less than an hour ago')
    expect(ago(hoursAgo(5), NOW)).toBe('5 hours ago')
    expect(ago(daysAgo(9), NOW)).toBe('9 days ago')
  })

  it('formats backup timestamps in Kenya time', () => {
    expect(formatKenyaDateTime('2026-10-21T22:00:00Z')).toBe('22 Oct 2026, 01:00')
  })
})

describe('one lastAttempt per destination stream', () => {
  it.each(['success', 'notConnected', 'failure'] as const)('reads the %s outcome', (outcome) => {
    const lastAttempt =
      outcome === 'failure'
        ? {
            seq: 3,
            at: hoursAgo(1),
            outcome,
            stage: 'space' as const,
            reason: 'Backup drive nearly full',
          }
        : { seq: 3, at: hoursAgo(1), outcome }
    const r = record('daily', { lastSuccess: success(daysAgo(2)), lastAttempt })
    const result = statement({ records: [r], settings: { destinationKind: 'usb' } }, 'lastAttempt')
    expect(result.state).toBe(
      outcome === 'failure' ? 'failed' : outcome === 'success' ? 'ok' : 'unknown',
    )
    expect(flat(result)).toContain(
      outcome === 'failure'
        ? 'backup drive is nearly full'
        : outcome === 'success'
          ? 'Succeeded'
          : 'Not connected',
    )
  })

  it('lastSuccess still drives freshness after a successful lastAttempt', () => {
    const r = record('daily', {
      lastSuccess: success(daysAgo(20)),
      lastAttempt: { seq: 4, at: hoursAgo(1), outcome: 'success' },
    })
    expect(statement({ records: [r] }, 'lastAttempt').state).toBe('ok')
    expect(statement({ records: [r], settings: { maxDataLoss: '1d' } }, 'freshness').state).toBe(
      'attention',
    )
  })
})

describe('reading the records', () => {
  type Files = Record<string, unknown>
  const serve = (files: Files) => {
    fileMock.open.mockImplementation(async (path: string) => {
      if (!(path in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      const content = files[path]
      if (content === 'HANG') return new Promise(() => {})
      const bytes = Buffer.from(typeof content === 'string' ? content : JSON.stringify(content))
      return {
        stat: async () => ({ isFile: () => true, size: bytes.byteLength }),
        readFile: vi.fn(async () => bytes),
        close: async () => undefined,
      }
    })
  }
  const dir = '/var/run/lesson3-ops'
  let saved: string | undefined

  beforeEach(() => {
    fileMock.open.mockReset()
    saved = process.env.BACKUP_MAX_DATA_LOSS
    delete process.env.BACKUP_MAX_DATA_LOSS
    vi.stubEnv('BACKUP_DISK_DIR', '')
    vi.stubEnv('BACKUP_RCLONE_REMOTE', 'drive:backups')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    if (saved === undefined) delete process.env.BACKUP_MAX_DATA_LOSS
    else process.env.BACKUP_MAX_DATA_LOSS = saved
  })

  const keyed = async () => {
    const status = await collectBackupStatus(NOW)
    return Object.fromEntries(status.statements.map((s) => [s.key, s]))
  }

  it('reads per-stream records and the restore journal', async () => {
    serve({
      [`${dir}/backup/remote/daily.json`]: record('daily', {
        lastSuccess: success(hoursAgo(3)),
        history: [hoursAgo(3)],
      }),
      [`${dir}/restore-journal.json`]: {
        version: '1',
        id: '20261021T100000Z',
        state: 'provisional',
        backupDate: '2026-10-20',
        backupTime: '22:30 UTC',
        startedAt: hoursAgo(2),
        updatedAt: hoursAgo(1),
      },
    })
    const s = await keyed()
    expect(s['remote:lastAttempt'].state).toBe('ok')
    expect(s.restore.state).toBe('attention')
    expect(s.restore.value).toEqual(['Restored from the backup of 2026-10-21 — provisional'])
  })

  it('refuses an attempt number that is not a positive integer', async () => {
    serve({
      [`${dir}/backup/remote/daily.json`]: record('daily', {
        lastSuccess: { ...success(hoursAgo(1)), seq: 0 },
      }),
    })
    expect((await keyed())['remote:lastAttempt'].value).toEqual(['No backup attempt recorded'])
  })

  it('ignores a record that names a different stream from its file', async () => {
    serve({
      [`${dir}/backup/remote/daily.json`]: record('weekly', { lastSuccess: success(hoursAgo(1)) }),
    })
    expect((await keyed())['remote:lastAttempt'].value).toEqual(['No backup attempt recorded'])
  })

  it('does not mistake malformed records for evidence', async () => {
    serve({
      [`${dir}/backup/remote/daily.json`]: {
        version: 2,
        stream: 'daily',
        lastSuccess: 'yesterday',
      },
      // JavaScript rolls Feb 30 to March 2; it is not a backup that completed on Feb 30.
      [`${dir}/backup/remote/weekly.json`]: record('weekly', {
        lastSuccess: success('2026-02-30T03:25:34Z'),
      }),
      [`${dir}/backup/remote/backup-status.json`]: { version: 1, completedAt: 'yesterday' },
    })
    const s = await keyed()
    expect(s['remote:freshness'].value).toEqual(['No backup recorded on this server yet'])
    expect(s['remote:lastAttempt'].value).toEqual(['No backup attempt recorded'])
  })

  it('never reads an oversized file', async () => {
    const readFile = vi.fn()
    fileMock.open.mockImplementation(async (path: string) => {
      if (path !== `${dir}/backup/remote/daily.json`)
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return {
        stat: async () => ({ isFile: () => true, size: 8_193 }),
        readFile,
        close: async () => {},
      }
    })
    await keyed()
    expect(readFile).not.toHaveBeenCalled()
  })

  /**
   * ⚑ THE HANG IS THE FAILURE MODE A BIND MOUNT ADDS. An unbounded read would not degrade one
   * statement, it would hold the whole Manage page open. (Moved from systemFacts.spec with the reader.)
   */
  it('gives up on a wedged mount instead of hanging the page', async () => {
    serve({ [`${dir}/backup/remote/daily.json`]: 'HANG', [`${dir}/restore-journal.json`]: 'HANG' })
    const started = Date.now()
    const s = await keyed()
    expect(s['remote:freshness'].state).toBe('unknown')
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('reports the version-1 file only while no version-2 record exists', async () => {
    const v1 = {
      version: 1,
      completedAt: hoursAgo(5),
      stream: 'daily',
      destination: 'drive:x',
      filename: 'old.dump.age',
      encryptedBytes: 9,
    }
    serve({ [`${dir}/backup/remote/backup-status.json`]: v1 })
    expect((await keyed())['remote:freshness'].value).toEqual(['Unknown — history incomplete'])
    serve({
      [`${dir}/backup/remote/backup-status.json`]: v1,
      [`${dir}/backup/remote/daily.json`]: record('daily', {
        lastSuccess: success(hoursAgo(1)),
        history: [hoursAgo(1)],
      }),
    })
    expect((await keyed())['remote:freshness'].value).toEqual([
      'Up to date — ',
      'Daily backup · covers work up to ',
      { at: hoursAgo(1) },
    ])
  })

  it('passes host uptime to the status for each destination and shows overdue if the read fails', async () => {
    vi.stubEnv('BACKUP_RCLONE_REMOTE', '/mnt/usb')
    const daily = record('daily', { lastSuccess: success(daysAgo(37)) })
    serve({ [`${dir}/backup/disk/daily.json`]: daily, [`${dir}/backup/usb/daily.json`]: daily })
    hostUptime.mockReturnValueOnce(7140)
    const waiting = await keyed()
    expect(waiting['disk:freshness'].state).toBe('unknown')
    expect(waiting['usb:freshness'].state).toBe('unknown')
    hostUptime.mockImplementationOnce(() => {
      throw new Error('Cannot read uptime')
    })
    const overdue = await keyed()
    expect(overdue['disk:freshness'].state).toBe('attention')
    expect(overdue['usb:freshness'].state).toBe('attention')
  })
  it('keeps new destination evidence separate and defaults USB freshness to 30 days', async () => {
    vi.stubEnv('BACKUP_MAX_DATA_LOSS', '1d')
    vi.stubEnv('BACKUP_DISK_DIR', '/var/lib/lesson3-backups')
    vi.stubEnv('BACKUP_RCLONE_REMOTE', '/mnt/usb')
    serve({
      [`${dir}/backup/disk/daily.json`]: record('daily', { lastSuccess: success(hoursAgo(1)) }),
      [`${dir}/backup/usb/daily.json`]: record('daily', {
        lastSuccess: success(daysAgo(34)),
        lastAttempt: { outcome: 'notConnected', seq: 2, at: hoursAgo(1), reason: 'Not connected' },
      }),
    })
    const s = await keyed()
    expect(s['disk:freshness'].state).toBe('ok')
    expect(flat(s['disk:freshness'])).toContain(
      'will not survive disk failure, theft, fire or a reinstall wipe',
    )
    expect(s['usb:freshness'].state).toBe('attention')
    expect(s['usb:freshness'].label).toBe('USB backup')
    expect(flat(s['usb:freshness'])).toContain('Plug in the backup drive')
    expect(s['usb:lastAttempt']).toMatchObject({
      state: 'unknown',
      value: ['Not connected ', { at: hoursAgo(1) }, ' · daily backup'],
    })
    expect(s.fullRecovery.value).toEqual(['Not yet tested'])
  })

  it('reports the default disk folder as not set up until it has a backup, without overriding a chosen folder', async () => {
    // The standard folder, as `.env.example` (and so the updater's missing-key check) writes it.
    vi.stubEnv('BACKUP_DISK_DIR', '/var/lib/lesson3-backups')
    vi.stubEnv('BACKUP_RCLONE_REMOTE', 'drive:backups')
    serve({
      [`${dir}/backup/remote/daily.json`]: record('daily', { lastSuccess: success(hoursAgo(1)) }),
    })
    const unset = await keyed()
    expect(unset['disk:freshness']).toMatchObject({ label: 'Disk backup', state: 'unknown' })
    expect(flat(unset['disk:freshness'])).toContain('None set up')
    expect(unset['disk:routine']).toBeUndefined()
    expect(unset['remote:freshness'].label).toBe('Remote backup')

    vi.stubEnv('BACKUP_DISK_DIR', '/srv/school-backups')
    const chosen = await keyed()
    expect(flat(chosen['disk:freshness'])).not.toContain('None set up')
  })

  it('does not treat an absent but recent USB as a failed backup', async () => {
    vi.stubEnv('BACKUP_RCLONE_REMOTE', '/mnt/usb')
    serve({
      [`${dir}/backup/usb/daily.json`]: record('daily', {
        lastSuccess: { ...success(daysAgo(20)), seq: 1 },
        lastAttempt: { outcome: 'notConnected', seq: 2, at: hoursAgo(1), reason: 'Not connected' },
      }),
    })
    const s = await keyed()
    expect(s['usb:freshness'].state).toBe('ok')
    expect(flat(s['usb:freshness'])).toContain('USB reminder limit: 30 days')
    expect(flat(s['usb:freshness'])).not.toContain('Agreed')
    expect(s['usb:lastAttempt'].state).toBe('unknown')
  })

  it('honours a separately configured USB age', async () => {
    vi.stubEnv('BACKUP_RCLONE_REMOTE', '/mnt/usb')
    vi.stubEnv('BACKUP_USB_MAX_AGE', '7d')
    serve({
      [`${dir}/backup/usb/daily.json`]: record('daily', { lastSuccess: success(daysAgo(8)) }),
    })
    expect((await keyed())['usb:freshness'].state).toBe('attention')
  })

  it('keeps relocated older records scoped to the external destination', async () => {
    serve({
      [`${dir}/backup/remote/daily.json`]: record('daily', { lastSuccess: success(hoursAgo(1)) }),
    })
    const evidence = await collectBackupEvidence({
      diskDir: '/backups',
      destination: 'drive:backups',
    })
    expect(evidence.grouped.find((d) => d.kind === 'disk')?.records).toEqual([])
    expect(evidence.grouped.find((d) => d.kind === 'remote')?.records).toHaveLength(1)
  })

  it('reads a destination failure without reviving archived successes', async () => {
    vi.stubEnv('BACKUP_RCLONE_REMOTE', 'drive:backups')
    serve({
      [`${dir}/backup/remote/pre3a/daily.json`]: record('daily', {
        lastSuccess: success(hoursAgo(1)),
      }),
      [`${dir}/backup/remote/daily.json`]: record('daily', {
        lastAttempt: {
          outcome: 'failure',
          at: hoursAgo(1),
          stage: 'destination',
          reason: 'Foreign installation',
        },
      }),
    })
    const s = await keyed()
    expect(s['remote:lastAttempt'].state).toBe('failed')
    expect(flat(s['remote:freshness'])).not.toContain('Work saved before')
  })

  it('a damaged new record cannot revive an older success', async () => {
    vi.stubEnv('BACKUP_RCLONE_REMOTE', 'drive:backups')
    serve({
      [`${dir}/backup/remote/pre3a/daily.json`]: record('daily', {
        lastSuccess: success(hoursAgo(1)),
      }),
      [`${dir}/backup/remote/daily.json`]: '{damaged',
    })
    expect((await keyed())['remote:lastAttempt'].value).toEqual(['No backup attempt recorded'])
  })

  it('continues reading version 1 for external backups alongside new disk records', async () => {
    vi.stubEnv('BACKUP_DISK_DIR', '/backups')
    vi.stubEnv('BACKUP_RCLONE_REMOTE', '/mnt/usb')
    serve({
      [`${dir}/backup/disk/daily.json`]: record('daily', { lastSuccess: success(hoursAgo(1)) }),
      [`${dir}/backup/usb/backup-status.json`]: {
        version: 1,
        stream: 'daily',
        completedAt: daysAgo(2),
        destination: '/mnt/usb',
        filename: 'older.dump.age',
        encryptedBytes: 4,
      },
    })
    const s = await keyed()
    expect(s['usb:freshness'].value).toEqual(['Unknown — history incomplete'])
    expect(s['disk:lastAttempt'].state).toBe('ok')
  })

  it('rejects malformed disconnected events instead of displaying them', async () => {
    vi.stubEnv('BACKUP_RCLONE_REMOTE', '/mnt/usb')
    serve({
      [`${dir}/backup/usb/daily.json`]: record('daily', {
        lastAttempt: { outcome: 'notConnected', seq: -1, at: 'yesterday', reason: 'Not connected' },
      }),
    })
    expect((await keyed())['usb:lastAttempt'].value).toEqual(['No backup attempt recorded'])
  })
  it('applies the USB reminder age to relocated old-format evidence', async () => {
    vi.stubEnv('BACKUP_RCLONE_REMOTE', '/mnt/usb')
    vi.stubEnv('BACKUP_MAX_DATA_LOSS', '1d')
    serve({
      [`${dir}/backup/usb/daily.json`]: record('daily', { lastSuccess: success(daysAgo(20)) }),
    })
    expect((await keyed())['usb:freshness'].state).toBe('ok')
  })
  it.each([
    { outcome: 'unknown', at: hoursAgo(1) },
    { outcome: 'failure', at: hoursAgo(1), reason: 'missing stage' },
    { outcome: 'notConnected', at: 'yesterday' },
    { outcome: 'success', seq: -1, at: hoursAgo(1) },
  ])('rejects a malformed lastAttempt: %j', async (lastAttempt) => {
    serve({ [`${dir}/backup/remote/daily.json`]: { ...record('daily'), lastAttempt } })
    expect((await keyed())['remote:lastAttempt'].value).toEqual(['No backup attempt recorded'])
  })

  it('accepts records containing lastAttempt without either retired field', async () => {
    const r = record('daily', {
      lastAttempt: { seq: 1, at: hoursAgo(1), outcome: 'success' },
    })
    serve({ [`${dir}/backup/remote/daily.json`]: r })
    expect((await keyed())['remote:lastAttempt'].state).toBe('ok')
  })

  it('never reads the pre-3a directory layout or revives its records', async () => {
    serve({ [`${dir}/backup/daily.json`]: record('daily', { lastSuccess: success(hoursAgo(1)) }) })
    expect((await keyed())['remote:lastAttempt'].value).toEqual(['No backup attempt recorded'])
    expect(fileMock.open.mock.calls.map(([path]) => path)).not.toContain(`${dir}/backup/daily.json`)
  })

  describe("the copy of Classroom Navigator's backup", () => {
    const FILE = 'navigator-20261021T100000Z.tar.gz.age'
    const copied = { completedAt: hoursAgo(1), filename: FILE, createdAt: hoursAgo(2) }
    const copyMadeAt = (createdAt: string) => ({
      ...copied,
      createdAt,
      sizeBytes: 143_654_912,
      destination: '/srv/backups',
    })
    const navigator = (over: Record<string, unknown> = {}) => ({
      version: 1,
      stream: 'navigator',
      lastSuccess: { ...copied, sizeBytes: 143_654_912, destination: '/srv/backups' },
      lastAttempt: { seq: 2, at: hoursAgo(0), outcome: 'success' },
      lastFailure: null,
      newest: { createdAt: hoursAgo(2), lastError: null },
      ...over,
    })
    const failure = (stage: string) => ({ at: hoursAgo(0), stage, reason: `the ${stage} reason` })
    const lines = async (files: Partial<Record<'disk' | 'usb' | 'remote', unknown>>, now = NOW) => {
      vi.stubEnv('BACKUP_DISK_DIR', '/srv/backups')
      vi.stubEnv('BACKUP_RCLONE_REMOTE', '/media/usb')
      serve(
        Object.fromEntries(
          Object.entries(files).map(([kind, value]) => [
            `${dir}/backup/${kind}/navigator.json`,
            value,
          ]),
        ),
      )
      const status = await collectBackupStatus(now)
      return {
        shown: status.statements.filter(({ key }) => key.endsWith(':navigator')),
        technical: status.technical.filter(({ label }) => label.includes('Navigator')),
        all: JSON.stringify(status),
      }
    }

    it('shows one line for each place, with the time of the copy', async () => {
      const { shown, technical } = await lines({ disk: navigator(), usb: navigator() })
      expect(shown.map(({ key, label, state }) => [key, label, state])).toEqual([
        ['disk:navigator', 'Disk copy of Classroom Navigator', 'ok'],
        ['usb:navigator', 'USB copy of Classroom Navigator', 'ok'],
      ])
      expect(shown[0].value).toEqual([
        'Classroom Navigator: last copy ',
        { at: copied.completedAt },
        '.',
      ])
      expect(technical[0].value).toContain(FILE)
    })

    it('says nothing on a server without Classroom Navigator', async () => {
      const none = navigator({
        lastSuccess: null,
        lastAttempt: { seq: 2, at: hoursAgo(0), outcome: 'notInstalled' },
        newest: null,
      })
      for (const files of [{}, { disk: none, usb: none }])
        expect((await lines(files)).all).not.toContain('Navigator')
      // It was removed: an older record for a drive no longer in use does not bring the line back.
      const old = navigator({ lastAttempt: { seq: 1, at: daysAgo(9), outcome: 'success' } })
      expect((await lines({ disk: none, usb: old })).all).not.toContain('Navigator')
    })

    it('never reads a record for a remote', async () => {
      expect((await lines({ remote: navigator() })).all).not.toContain('Navigator')
    })

    it("shows Classroom Navigator's own last error on the line, beside a good copy", async () => {
      const newest = { createdAt: hoursAgo(2), lastError: 'No space left\n on the disk.' }
      const { shown } = await lines({ disk: navigator({ newest }) })
      expect(shown[0].state).toBe('failed')
      expect(flat({ ...shown[0], detail: undefined })).toBe(
        `Classroom Navigator: last copy <${copied.completedAt}>. ` +
          "Classroom Navigator's last backup failed: No space left on the disk.",
      )
    })

    it('warns when the newest backup is more than 2 days old', async () => {
      const aged = (createdAt: string) =>
        lines({ disk: navigator({ newest: { createdAt, lastError: null } }) })
      const { shown } = await aged(hoursAgo(49))
      expect(shown[0].state).toBe('attention')
      expect(shown[0].value.slice(3)).toEqual([
        ' Classroom Navigator has not made a backup since ',
        { at: hoursAgo(49), dayOnly: true },
        '. Leave the server on at lunchtime, or ask the ARES technician.',
      ])
      expect((await aged(hoursAgo(48))).shown[0].state).toBe('ok')
    })

    it('becomes overdue as time passes, also when nothing has looked again', async () => {
      const files = { disk: navigator(), usb: navigator() } // Navigator's backup was 2 hours old.
      const after = async (hours: number) =>
        (await lines(files, new Date(NOW.getTime() + hours * 3_600_000))).shown
      expect((await after(46)).map(({ state }) => state)).toEqual(['ok', 'ok'])
      for (const hours of [47, 24 * 30]) {
        const shown = await after(hours)
        expect(shown.map(({ state }) => state)).toEqual(['attention', 'attention'])
        expect(flat(shown[0])).toContain('Classroom Navigator has not made a backup since')
      }
    })

    it('uses the newest look for a USB drive that has been away', async () => {
      const usb = navigator({
        lastSuccess: copyMadeAt(daysAgo(9)),
        lastAttempt: { seq: 1, at: daysAgo(5), outcome: 'success' },
        newest: { createdAt: hoursAgo(2), lastError: null },
      })
      const { shown } = await lines({ disk: navigator(), usb })
      expect(shown.map(({ state }) => state)).toEqual(['ok', 'ok'])
    })

    it('judges the USB copy by its own age and explains a disconnected last try', async () => {
      const usb = navigator({
        lastSuccess: copyMadeAt(daysAgo(31)),
        lastAttempt: { seq: 3, at: daysAgo(1), outcome: 'notConnected' },
        newest: { createdAt: hoursAgo(2), lastError: null },
      })
      const { shown } = await lines({ disk: navigator(), usb })
      expect(shown[0].state).toBe('ok')
      expect(shown[1].state).toBe('attention')
      expect(flat(shown[1])).toContain('Plug in the backup drive')
      expect(flat(shown[1])).toContain('USB drive was not connected at the last try')
      expect(shown[1].value).toContainEqual({ at: copied.completedAt })
    })

    it('keeps a recent USB copy healthy when the drive was away', async () => {
      const usb = navigator({
        lastSuccess: copyMadeAt(daysAgo(3)),
        lastAttempt: { seq: 3, at: daysAgo(1), outcome: 'notConnected' },
        newest: { createdAt: hoursAgo(2), lastError: null },
      })
      const { shown } = await lines({ usb })
      expect(shown[0].state).toBe('ok')
      expect(flat(shown[0])).toContain('USB drive was not connected at the last try')
    })

    it('uses BACKUP_USB_MAX_AGE for the USB copy age', async () => {
      vi.stubEnv('BACKUP_USB_MAX_AGE', '7d')
      const usb = navigator({
        lastSuccess: copyMadeAt(daysAgo(8)),
        newest: { createdAt: hoursAgo(2), lastError: null },
      })
      expect((await lines({ usb })).shown[0].state).toBe('attention')
    })

    it('warns when only the disk copy is old, and avoids repeating Navigator own-age warning', async () => {
      const disk = navigator({
        lastSuccess: copyMadeAt(daysAgo(3)),
        newest: { createdAt: hoursAgo(2), lastError: null },
      })
      const { shown } = await lines({ disk })
      expect(shown[0].state).toBe('attention')
      expect(flat(shown[0])).toContain('copy on the server disk is from')

      const noRecentNavigatorBackup = navigator({
        lastSuccess: copyMadeAt(daysAgo(3)),
        newest: { createdAt: daysAgo(3), lastError: null },
      })
      const duplicate = (await lines({ disk: noRecentNavigatorBackup })).shown[0]
      expect(flat(duplicate)).toContain('Classroom Navigator has not made a backup since')
      expect(flat(duplicate)).not.toContain('copy on the server disk is from')
    })

    it('keeps a USB failure visible beside a fresh disk copy', async () => {
      const usb = navigator({
        lastAttempt: { seq: 3, outcome: 'failure', ...failure('destination') },
        newest: { createdAt: hoursAgo(2), lastError: null },
      })
      const { shown } = await lines({ disk: navigator(), usb })
      expect(shown.map(({ state }) => state)).toEqual(['ok', 'failed'])
    })

    it('believes the last look when both ended in the same second', async () => {
      const at = hoursAgo(0)
      const looked = (seq: number, lastError: string | null, createdAt = hoursAgo(2)) =>
        navigator({
          lastAttempt: { seq, at, outcome: 'success' },
          newest: { createdAt, lastError },
        })
      const states = async (disk: unknown, usb: unknown) =>
        (await lines({ disk, usb })).shown.map(({ state }) => state)
      // The disk was looked at first. Then Navigator reported a failure, or its file was old, or all was well.
      expect(await states(looked(4, null), looked(5, 'disk full'))).toEqual(['failed', 'failed'])
      expect(await states(looked(4, null), looked(5, null, daysAgo(3)))).toEqual([
        'attention',
        'attention',
      ])
      expect(await states(looked(4, 'disk full'), looked(5, null))).toEqual(['ok', 'ok'])
      expect(await states(looked(5, 'disk full'), looked(4, null))).toEqual(['failed', 'failed'])
    })

    it('is neutral about a drive that is away, with or without an earlier copy', async () => {
      const lastAttempt = { seq: 2, at: hoursAgo(0), outcome: 'notConnected' }
      expect((await lines({ usb: navigator({ lastAttempt }) })).shown[0].state).toBe('ok')
      const { shown } = await lines({ usb: navigator({ lastAttempt, lastSuccess: null }) })
      expect(shown[0]).toMatchObject({
        state: 'unknown',
        value: expect.arrayContaining([
          'Classroom Navigator: no copy yet.',
          expect.stringContaining('not connected at the last try'),
        ]),
      })
    })

    it.each([
      [
        'access',
        "Content Manager's backup can't read Classroom Navigator's backups. Ask the ARES technician.",
      ],
      ['source', "Classroom Navigator's newest backup file is missing or damaged."],
      ['space', 'The backup drive is nearly full.'],
      ['destination', "Classroom Navigator's backup could not be copied."],
      ['encrypt', "Classroom Navigator's backup could not be copied."],
    ])('says in plain words why a copy failed (%s)', async (stage, words) => {
      const { shown, technical } = await lines({
        usb: navigator({
          lastAttempt: { seq: 2, outcome: 'failure', ...failure(stage) },
          lastFailure: failure(stage),
        }),
      })
      expect(shown[0].state).toBe('failed')
      expect(flat(shown[0])).toContain(`The last try failed. ${words}`)
      expect(flat(shown[0])).toContain('last copy')
      // The exact reason is for the technician.
      expect(flat(shown[0])).not.toContain(`the ${stage} reason`)
      expect(JSON.stringify(technical)).toContain(`the ${stage} reason`)
    })

    it('leaves our own backup lines as they were when the Navigator copy fails', async () => {
      const own = {
        [`${dir}/backup/disk/daily.json`]: record('daily', {
          lastSuccess: success(hoursAgo(1)),
          history: [hoursAgo(1)],
        }),
      }
      vi.stubEnv('BACKUP_DISK_DIR', '/srv/backups')
      serve(own)
      const before = await keyed()
      serve({
        ...own,
        [`${dir}/backup/disk/navigator.json`]: navigator({
          lastAttempt: { seq: 2, outcome: 'failure', ...failure('source') },
        }),
      })
      const { 'disk:navigator': line, ...after } = await keyed()
      expect(line.state).toBe('failed')
      expect(after).toEqual(before)
    })

    it('ignores a malformed record', async () => {
      for (const bad of [
        '{"version": 1',
        navigator({ version: 2 }),
        navigator({ stream: 'daily' }),
        navigator({ lastAttempt: { seq: 2, at: 'yesterday', outcome: 'success' } }),
        navigator({ lastAttempt: { at: hoursAgo(0), outcome: 'success' } }),
        navigator({ lastAttempt: { seq: 0, at: hoursAgo(0), outcome: 'success' } }),
        navigator({ lastAttempt: { seq: 2, at: hoursAgo(0), outcome: 'maybe' } }),
        navigator({ lastAttempt: { seq: 2, at: hoursAgo(0), outcome: 'failure' } }),
        navigator({ lastSuccess: { ...copied, sizeBytes: 0 } }),
        navigator({ newest: { createdAt: '2026-02-30T10:00:00Z', lastError: null } }),
        navigator({ newest: { createdAt: null, lastError: 5 } }),
      ])
        expect((await lines({ disk: bad })).shown).toEqual([])
    })
  })

  it('says to add a USB drive when none is configured', async () => {
    serve({})
    const s = await keyed()
    expect(flat(s['usb:freshness'])).toContain(
      'None set up. Add a USB drive for a backup that can leave the building.',
    )
  })

  it('reports password locking only from a valid receipt matching the configured school key', async () => {
    vi.stubEnv('BACKUP_AGE_RECIPIENT_SCHOOL', 'age1schoolrecipient')
    const receipt = {
      version: 1,
      installationId: '11111111-1111-1111-1111-111111111111',
      recipient: 'age1schoolrecipient',
      keyCreatedAt: daysAgo(2),
      completedAt: hoursAgo(1),
    }
    serve({ [`${dir}/backup-setup.json`]: receipt })
    expect((await keyed()).recoveryKey).toMatchObject({
      state: 'ok',
      value: ['Password-locked (set up ', { at: daysAgo(2), dayOnly: true }, ')'],
    })
    serve({ [`${dir}/backup-setup.json`]: { ...receipt, recipient: 'age1otherrecipient' } })
    expect(flat((await keyed()).recoveryKey)).not.toContain('Password-locked')
    serve({ [`${dir}/backup-setup.json`]: { ...receipt, keyCreatedAt: 'yesterday' } })
    expect(flat((await keyed()).recoveryKey)).not.toContain('Password-locked')
  })
})

describe('the getting-started backup fact', () => {
  const settings = { maxDataLoss: '1d' }

  it('uses the newest recorded routine success within the freshness limit', () => {
    expect(
      derive({
        settings,
        records: [
          record('daily', { lastSuccess: success(hoursAgo(24), hoursAgo(23)), lastAttempt: null }),
          record('weekly', { lastSuccess: success(hoursAgo(4), hoursAgo(3)) }),
          record('premigrate', { lastSuccess: success(hoursAgo(1)) }),
        ],
      }).recentRoutineSuccessAt,
    ).toBe(hoursAgo(3))
  })

  it('requires a routine success that holds work within the applicable limit', () => {
    const records = [
      record('daily', { lastSuccess: success(hoursAgo(25), hoursAgo(1)) }),
      record('weekly', { lastSuccess: success(hoursAgo(25)) }),
      record('monthly', { lastSuccess: success(hoursAgo(-1)) }),
      record('premigrate', { lastSuccess: success(hoursAgo(2)) }),
    ]
    expect(derive({ records, settings }).recentRoutineSuccessAt).toBeNull()
    expect(
      derive({ records: [record('daily', { lastSuccess: success(hoursAgo(1)) })] })
        .recentRoutineSuccessAt,
    ).toBe(hoursAgo(1))
  })
})
