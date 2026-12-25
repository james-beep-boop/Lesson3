/**
 * Usage counts (issue 877) without a database: the week and period arithmetic (Monday start,
 * Africa/Nairobi), the statements one action writes (no user id in a count row, sign-in counted for
 * the school only, repeated scopes merged), who is counted, that a count never throws, and the
 * collections' API access. The database behaviour (atomic increments, closing periods) is pinned in
 * `tests/int/usageCounts.int.spec.ts`.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import type { Payload, PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { UsageCounts, UsageSeen } from '../../src/collections/UsageCounts'
import { SUPPORTING_FILE_KINDS } from '../../src/lib/supportingFiles'
import { termsInUse, type TermCorrection } from '../../src/lib/termDates'
import { onCommit } from '../../src/lib/txDb'
import {
  closedKey,
  countKey,
  countSignIn,
  countUsage,
  lastWeekOf,
  lessonKeyAt,
  NOT_A_SIGN_IN,
  periodNumbers,
  planKeyOf,
  recordUsage,
  runningPeriods,
  supportingFileAction,
  usageWeek,
} from '../../src/lib/usageCounts'

const dialect = new PgDialect()

function stubPayload(plans: { id: number; aresUnitId?: string | null; subjectGrade: number }[]) {
  const statements: { sql: string; params: unknown[] }[] = []
  const drizzle = {
    execute: vi.fn(async (query: never) => {
      statements.push(dialect.sqlToQuery(query))
      return { rows: [] }
    }),
    transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(drizzle)),
  }
  const payload = {
    find: vi.fn(async () => ({ docs: plans })),
    // The term dates in use: the shipped ones, no school corrections.
    findGlobal: vi.fn(async () => ({ termCorrections: [] as TermCorrection[] })),
    db: { drizzle },
    logger: { error: vi.fn() },
  }
  return { payload: payload as unknown as Payload & typeof payload, statements }
}

const staff = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  collection: 'users',
  ...extra,
})

/** The count rows a statement adds: [key, week, action, subject-grade, plan, lesson, count]. */
const COUNT_COLUMNS = 7

/** The action rows of a counts statement, without the "counting started" row each one carries. */
const actionRows = (params: unknown[]) =>
  chunk(params, COUNT_COLUMNS).filter((row) => row[2] !== 'counting-started')

/** The seen rows one statement inserts: [key, period, start, subject-grade, user, first week, closed]. */
const SEEN_COLUMNS = 7

describe('weeks and periods', () => {
  it('starts the week on Monday in Africa/Nairobi (UTC+3)', () => {
    expect(usageWeek(new Date('2026-12-16T12:00:00Z'))).toBe('2026-12-14')
    // Sunday 23:59:59 in Nairobi is still the old week; Monday 00:00 is the new one.
    expect(usageWeek(new Date('2026-12-13T20:59:59Z'))).toBe('2026-12-07')
    expect(usageWeek(new Date('2026-12-13T21:00:00Z'))).toBe('2026-12-14')
    // A week can start in the year before.
    expect(usageWeek(new Date('2027-01-01T09:00:00Z'))).toBe('2026-12-28')
  })

  const terms = termsInUse()
  const starts = (at: string) =>
    Object.fromEntries(runningPeriods(new Date(at), terms).map((row) => [row.period, row.start]))

  it('starts each period on its first day, in Nairobi; a term by its key, only while it runs', () => {
    expect(starts('2026-12-16T12:00:00Z')).toEqual({ week: '2026-12-14', year: '2026-01-01' })
    expect(starts('2026-12-31T20:59:00Z').year).toBe('2026-01-01')
    expect(starts('2026-12-31T21:00:00Z').year).toBe('2027-01-01')
    // Term 3, 2026 runs Mon 24 Aug to Fri 23 Oct (Nairobi days).
    expect(starts('2026-08-23T20:59:59Z').term).toBeUndefined()
    expect(starts('2026-08-23T21:00:00Z').term).toBe('2026-T3')
    expect(starts('2026-10-23T20:59:59Z').term).toBe('2026-T3')
    expect(starts('2026-10-23T21:00:00Z').term).toBeUndefined()
  })

  it('names the last week a period covers', () => {
    expect(lastWeekOf('week', '2026-12-14', terms)).toBe('2026-12-14')
    expect(lastWeekOf('year', '2026-01-01', terms)).toBe('2026-12-28')
    expect(lastWeekOf('year', '2028-01-01', terms)).toBe('2028-12-25')
    // Term 1, 2026 ends Thursday 2 April: its last week starts Monday 30 March.
    expect(lastWeekOf('term', '2026-T1', terms)).toBe('2026-03-30')
    expect(lastWeekOf('term', '2031-T1', terms)).toBeNull()
  })
})

describe('count keys', () => {
  it('tell every scope apart, and keep one "counting started" row', () => {
    const base = { action: 'plan-opened', week: '2026-12-14' }
    const keys = [
      countKey(base),
      countKey({ ...base, subjectGrade: 1 }),
      countKey({ ...base, subjectGrade: 1, planKey: 'U' }),
      countKey({ ...base, subjectGrade: 1, planKey: 'U', lessonKey: 'L' }),
      countKey({ ...base, subjectGrade: 1, planKey: 'U|L' }),
      countKey({ ...base, week: '2026-12-21' }),
      countKey({ ...base, action: 'unique-users', periodKind: 'week', periodStart: '2026-12-14' }),
      countKey({ ...base, action: 'unique-users', periodKind: 'year', periodStart: '2026-01-01' }),
    ]
    expect(new Set(keys).size).toBe(keys.length)
    expect(countKey({ action: 'counting-started', week: '2026-12-14' })).toBe(
      countKey({ action: 'counting-started', week: '2031-01-06' }),
    )
  })
})

describe('plan and lesson keys: nothing without an ARES ID shares a row', () => {
  it('keys a plan by its ARES unit ID, else by its own id', () => {
    expect(planKeyOf({ id: 5, aresUnitId: 'UNIT' })).toBe('ares:UNIT')
    expect(planKeyOf({ id: 5, aresUnitId: null })).toBe('plan:5')
    expect(planKeyOf({ id: 6 })).toBe('plan:6')
    expect(planKeyOf({ id: 5 })).not.toBe(planKeyOf({ id: 6 }))
  })

  it('keys a lesson by its ARES lesson ID, else by the key the repository tracks it by', () => {
    const version = {
      lessons: [
        { number: 1, lessonId: 'A', title: 'Cells' },
        { number: 2, title: 'Tissues' },
        { number: 3, title: 'Organs' },
        { number: 4, title: 'Organs' },
      ],
      lessonKeys: ['', 'local:abc', '', ''],
    }
    expect(lessonKeyAt(version, 1)).toBe('ares:A')
    expect(lessonKeyAt(version, 2)).toBe('local:abc')
    const legacy = [lessonKeyAt(version, 3), lessonKeyAt(version, 4)]
    expect(legacy[0]).toMatch(/^legacy:/)
    expect(new Set([...legacy, 'ares:A', 'local:abc']).size).toBe(4)
    expect(lessonKeyAt(version, 5)).toBeNull()
    expect(lessonKeyAt(version, null)).toBeNull()
    expect(lessonKeyAt({}, 1)).toBeNull()
  })

  it('counts two plans without ARES IDs on two rows', async () => {
    const { payload, statements } = stubPayload([
      { id: 5, aresUnitId: null, subjectGrade: 7 },
      { id: 6, aresUnitId: null, subjectGrade: 7 },
    ])
    await recordUsage(payload, {
      action: 'plan-opened',
      targets: [{ planId: 5 }, { planId: 6 }],
      userId: 1,
      at: new Date('2026-12-16T12:00:00Z'),
    })
    const rows = actionRows(statements[0]!.params)
    expect(rows.map((row) => [row[4], row[6]])).toEqual([
      ['plan:5', 1],
      ['plan:6', 1],
    ])
  })
})

describe('supporting file downloads, by kind', () => {
  it('counts every kind but presentation pictures, with its own action or download-other', () => {
    const actions = Object.fromEntries(
      SUPPORTING_FILE_KINDS.map(({ value }) => [value, supportingFileAction(value)]),
    )
    expect(actions).toEqual({
      'quick-check': 'download-quick-check',
      'answer-key': 'download-answer-key',
      'student-materials': 'download-other',
      'materials-teacher-key': 'download-other',
      'assessment-materials': 'download-other',
      'deck-art': null,
      other: 'download-other',
    })
  })
})

describe('recording one action', () => {
  const at = new Date('2026-12-16T12:00:00Z')

  it('writes the plan and lesson scope with no user id, and marks the user seen', async () => {
    const { payload, statements } = stubPayload([{ id: 5, aresUnitId: 'UNIT', subjectGrade: 7 }])
    await recordUsage(payload, {
      action: 'download-presentation',
      targets: [{ planId: 5, lessonKey: 'ares:L1' }],
      userId: 4242,
      at,
    })
    const [counts, lock, seen] = statements
    expect(counts!.sql).toContain('INSERT INTO "usage_counts"')
    expect(counts!.sql).toContain('"count" = "usage_counts"."count" + EXCLUDED."count"')
    expect(actionRows(counts!.params)).toEqual([
      [
        countKey({
          action: 'download-presentation',
          week: '2026-12-14',
          subjectGrade: 7,
          planKey: 'ares:UNIT',
          lessonKey: 'ares:L1',
        }),
        '2026-12-14',
        'download-presentation',
        7,
        'ares:UNIT',
        'ares:L1',
        1,
      ],
    ])
    expect(counts!.params).not.toContain(4242)
    // And the "counting started" row, adding 0: written only if missing, never moved.
    expect(chunk(counts!.params, COUNT_COLUMNS)[1]).toEqual([
      countKey({ action: 'counting-started', week: '2026-12-14' }),
      '2026-12-14',
      'counting-started',
      null,
      null,
      null,
      0,
    ])
    // The seen list is written under the shared lock, in its own transaction, and never into a
    // period already closed.
    expect(payload.db.drizzle.transaction).toHaveBeenCalledTimes(1)
    expect(lock!.sql).toContain('pg_advisory_xact_lock_shared')
    expect(seen!.sql).toContain('INSERT INTO "usage_seen"')
    expect(seen!.sql).toContain('WHERE NOT EXISTS')
    // Of two writes for one person, the earlier first week stays, whichever finishes first.
    expect(seen!.sql).toContain('LEAST("usage_seen"."first_week", EXCLUDED."first_week")')
    // School and subject-grade, for the week and the year, each with the week first seen.
    const seenRows = chunk(seen!.params, SEEN_COLUMNS)
    expect(
      seenRows.map(([, period, start, sg, user, week]) => [period, start, sg, user, week]),
    ).toEqual([
      ['week', '2026-12-14', null, 4242, '2026-12-14'],
      ['week', '2026-12-14', 7, 4242, '2026-12-14'],
      ['year', '2026-01-01', null, 4242, '2026-12-14'],
      ['year', '2026-01-01', 7, 4242, '2026-12-14'],
    ])
    // "Closed" is the period's final school-wide number.
    expect(seenRows.map((row) => row[6])).toEqual([
      countKey({
        action: 'unique-users',
        week: '2026-12-14',
        periodKind: 'week',
        periodStart: '2026-12-14',
      }),
      countKey({
        action: 'unique-users',
        week: '2026-12-14',
        periodKind: 'week',
        periodStart: '2026-12-14',
      }),
      countKey({
        action: 'unique-users',
        week: '2026-12-28',
        periodKind: 'year',
        periodStart: '2026-01-01',
      }),
      countKey({
        action: 'unique-users',
        week: '2026-12-28',
        periodKind: 'year',
        periodStart: '2026-01-01',
      }),
    ])
  })

  it("marks the user seen in the running term too, by its key, using the school's dates", async () => {
    const { payload, statements } = stubPayload([{ id: 5, aresUnitId: 'UNIT', subjectGrade: 7 }])
    // This school closed Term 3, 2026 a week early.
    payload.findGlobal.mockResolvedValue({
      termCorrections: [{ year: 2026, term: 3, start: '2026-08-24', end: '2026-10-16' }],
    })
    const inTerm = new Date('2026-09-09T09:00:00Z')
    await recordUsage(payload, {
      action: 'plan-opened',
      targets: [{ planId: 5 }],
      userId: 3,
      at: inTerm,
    })
    const seenRows = chunk(statements.at(-1)!.params, SEEN_COLUMNS)
    expect(seenRows.filter((row) => row[1] === 'term')).toEqual([
      [expect.any(String), 'term', '2026-T3', null, 3, '2026-09-07', expect.any(String)],
      [expect.any(String), 'term', '2026-T3', 7, 3, '2026-09-07', expect.any(String)],
    ])
    // "Closed" is the term's final number, whichever week it was written in: a correction can move
    // the last week between this read and the close, so the key must not hold it.
    const closed = seenRows.find((row) => row[1] === 'term')![6]
    for (const week of ['2026-10-12', '2026-10-19', '2026-10-26']) {
      expect(closed).toBe(
        countKey({ action: 'unique-users', week, periodKind: 'term', periodStart: '2026-T3' }),
      )
    }
    expect(closed).toBe(closedKey('term', '2026-T3'))
    // A week's and a year's final numbers keep their last week in the key.
    expect(closedKey('week', '2026-09-07')).toBe(
      countKey({
        action: 'unique-users',
        week: '2026-09-07',
        periodKind: 'week',
        periodStart: '2026-09-07',
      }),
    )
    expect(closedKey('year', '2026-01-01')).toBe(
      countKey({
        action: 'unique-users',
        week: '2026-12-28',
        periodKind: 'year',
        periodStart: '2026-01-01',
      }),
    )

    // After the school's early closing, the same day of the Ministry's last week is a holiday.
    statements.length = 0
    await recordUsage(payload, {
      action: 'plan-opened',
      targets: [{ planId: 5 }],
      userId: 3,
      at: new Date('2026-10-20T09:00:00Z'),
    })
    expect(chunk(statements.at(-1)!.params, SEEN_COLUMNS).map((row) => row[1])).not.toContain(
      'term',
    )
  })

  it('counts a sign-in for the school only', async () => {
    const { payload, statements } = stubPayload([])
    await recordUsage(payload, { action: 'sign-in', targets: ['school'], userId: 9, at })
    expect(payload.find).not.toHaveBeenCalled()
    const [counts, , seen] = statements
    expect(actionRows(counts!.params).map((row) => row.slice(1))).toEqual([
      ['2026-12-14', 'sign-in', null, null, null, 1],
    ])
    expect(chunk(seen!.params, SEEN_COLUMNS).map(([, , , sg]) => sg)).toEqual([null, null])
  })

  it('merges repeated scopes into one row before writing', async () => {
    const { payload, statements } = stubPayload([{ id: 5, aresUnitId: null, subjectGrade: 7 }])
    await recordUsage(payload, {
      action: 'download-presentation',
      targets: [{ planId: 5 }, { planId: 5, lessonKey: null }, { planId: 5, lessonKey: 'L2' }],
      userId: 1,
      at,
    })
    const rows = actionRows(statements[0]!.params)
    expect(rows.map((row) => [row[5], row[6]])).toEqual([
      [null, 2],
      ['L2', 1],
    ])
  })

  it('skips a plan deleted since the action', async () => {
    const { payload, statements } = stubPayload([])
    await recordUsage(payload, { action: 'plan-opened', targets: [{ planId: 5 }], userId: 1, at })
    const counts = statements.find((s) => s.sql.includes('INSERT INTO "usage_counts"'))!
    expect(actionRows(counts.params)).toEqual([])
    const seen = statements.find((s) => s.sql.includes('INSERT INTO "usage_seen"'))!
    expect(chunk(seen.params, SEEN_COLUMNS).map(([, , , sg]) => sg)).toEqual([null, null])
  })
})

describe('the nightly numbers', () => {
  // 2032: week 1 starts Monday 29 December 2031; week 5 starts Monday 26 January 2032.
  const weeks = ['2031-12-29', '2032-01-05', '2032-01-12', '2032-01-19', '2032-01-26', '2032-02-02']
  const soFar = (rows: ReturnType<typeof periodNumbers>, subjectGrade: number | null) =>
    Object.fromEntries(
      rows
        .filter((r) => r.action === 'unique-users-so-far' && r.subjectGrade === subjectGrade)
        .map((r) => [r.week, r.count]),
    )

  it('counts each person from the week they were first seen, for every week up to the run', () => {
    const seen = [
      { subjectGrade: null, firstWeek: weeks[0]! },
      { subjectGrade: 7, firstWeek: weeks[0]! },
      // First active at 23:55 on Sunday of week five: in week five's number, whenever it is written.
      { subjectGrade: null, firstWeek: usageWeek(new Date('2032-02-01T20:55:00Z')) },
    ]
    expect(seen[2]!.firstWeek).toBe(weeks[4])
    // Monday's run (week six) rewrites every week, week five with the late person in it.
    const rows = periodNumbers('year', '2032-01-01', seen, weeks[5]!, false)
    expect(soFar(rows, null)).toEqual({
      [weeks[0]!]: 1,
      [weeks[1]!]: 1,
      [weeks[2]!]: 1,
      [weeks[3]!]: 1,
      [weeks[4]!]: 2,
      [weeks[5]!]: 2,
    })
    expect(soFar(rows, 7)[weeks[4]!]).toBe(1)
    expect(rows.some((r) => r.action === 'unique-users')).toBe(false)
  })

  it('writes the final number only when the period closes, on its last week', () => {
    const seen = [
      { subjectGrade: null, firstWeek: weeks[1]! },
      { subjectGrade: null, firstWeek: weeks[2]! },
    ]
    const rows = periodNumbers('week', weeks[2]!, seen, weeks[2]!, true)
    expect(rows.filter((r) => r.action === 'unique-users')).toMatchObject([
      { week: weeks[2], subjectGrade: null, count: 2, period: 'week', start: weeks[2] },
    ])
    // Nothing is written for a scope before its first active week (the screen tells "no data" from 0).
    expect(Object.keys(soFar(rows, null))).toEqual([weeks[1], weeks[2]])
  })
})

describe('a forum post', () => {
  const args = {
    action: 'forum-post' as const,
    targets: [{ planId: 5 }],
    userId: 9,
    at: new Date('2026-12-16T12:00:00Z'),
    post: { table: 'discussion_replies' as const, id: 31 },
  }

  it('keeps the key of the row it is counted on, in one transaction with the count', async () => {
    const { payload, statements } = stubPayload([{ id: 5, subjectGrade: 7 }])
    payload.db.drizzle.execute.mockImplementationOnce(async (query: never) => {
      statements.push(dialect.sqlToQuery(query))
      return { rows: [{ id: 31 }] as never[] }
    })
    await recordUsage(payload, args)
    expect(statements[0]!.sql).toMatch(/UPDATE "discussion_replies" SET "usage_key" = \$1/)
    const [row] = actionRows(statements[1]!.params)
    expect(row!.slice(1)).toEqual(['2026-12-14', 'forum-post', 7, 'plan:5', null, 1])
    expect(statements[0]!.params).toEqual([row![0], 31])
    // One transaction for the post and its count, one for the seen list.
    expect(payload.db.drizzle.transaction).toHaveBeenCalledTimes(2)
  })

  it('is not counted when it was withdrawn first; its author was still active', async () => {
    const { payload, statements } = stubPayload([{ id: 5, subjectGrade: 7 }])
    await recordUsage(payload, args)
    expect(statements[0]!.sql).toContain('"withdrawn_at" IS NULL')
    expect(statements.some(({ sql }) => sql.includes('INSERT INTO "usage_counts"'))).toBe(false)
    expect(statements.some(({ sql }) => sql.includes('INSERT INTO "usage_seen"'))).toBe(true)
  })
})

describe('who is counted, and failure', () => {
  it('counts only signed-in staff users', async () => {
    for (const user of [
      null,
      undefined,
      { id: 1 },
      { id: 1, collection: 'students', roles: ['siteAdmin'] },
    ]) {
      const { payload } = stubPayload([{ id: 5, subjectGrade: 7 }])
      await countUsage(payload, user, 'plan-opened', [{ planId: 5 }])
      expect(payload.db.drizzle.execute, JSON.stringify(user)).not.toHaveBeenCalled()
    }
    const { payload } = stubPayload([{ id: 5, subjectGrade: 7 }])
    await countUsage(payload, staff(3, { roles: ['siteAdmin'] }), 'plan-opened', [{ planId: 5 }])
    // The count, then the lock and the seen list.
    expect(payload.db.drizzle.execute).toHaveBeenCalledTimes(3)
  })

  it('never rejects: a failed write or a failed lookup is logged and the action goes on', async () => {
    const { payload } = stubPayload([{ id: 5, subjectGrade: 7 }])
    payload.db.drizzle.execute.mockRejectedValue(new Error('relation does not exist'))
    await expect(
      countUsage(payload, staff(3), 'download-pdf', [{ planId: 5 }]),
    ).resolves.toBeUndefined()
    await expect(
      countUsage(payload, staff(3), 'edit-saved', async () => {
        throw new Error('lookup failed')
      }),
    ).resolves.toBeUndefined()
    expect(payload.logger.error).toHaveBeenCalledTimes(2)
  })
})

describe('sign-in, after every session Payload issues', () => {
  const login = (payload: Payload, context: Record<string, unknown>) =>
    (countSignIn as (args: never) => unknown)({
      collection: { slug: 'users' },
      context,
      req: { payload },
      user: { id: 9, email: 'a@example.com' },
    } as never)

  it('counts the user for the school, and not a password re-check', async () => {
    const { payload, statements } = stubPayload([])
    expect(login(payload, {})).toMatchObject({ id: 9 })
    await vi.waitFor(() => expect(statements.length).toBe(3))
    expect(actionRows(statements[0]!.params).map((row) => row.slice(2))).toEqual([
      ['sign-in', null, null, null, 1],
    ])
    const quiet = stubPayload([])
    login(quiet.payload, { [NOT_A_SIGN_IN]: true })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(quiet.payload.db.drizzle.execute).not.toHaveBeenCalled()
  })
})

describe('API access', () => {
  const req = (user: unknown) => ({ req: { user } as PayloadRequest })
  const siteAdmin = staff(1, { roles: ['siteAdmin'] })
  const subjectAdmin = staff(2, { assignments: [{ role: 'subjectAdmin', subjectGrade: 7 }] })
  const editor = staff(3, { assignments: [{ role: 'editor', subjectGrade: 7 }] })
  const teacher = staff(4)
  const student = { ...siteAdmin, collection: 'students' }

  it('lets Site and Subject Administrators read the counts, and nobody else', () => {
    const read = UsageCounts.access!.read!
    expect(read(req(siteAdmin) as never)).toBe(true)
    expect(read(req(subjectAdmin) as never)).toBe(true)
    for (const user of [editor, teacher, student, null]) {
      expect(read(req(user) as never), JSON.stringify(user)).toBe(false)
    }
  })

  it('lets nobody write the counts, nor read or write the seen list', () => {
    for (const operation of ['create', 'update', 'delete'] as const) {
      expect(UsageCounts.access![operation]!(req(siteAdmin) as never), operation).toBe(false)
    }
    for (const operation of ['read', 'create', 'update', 'delete'] as const) {
      expect(UsageSeen.access![operation]!(req(siteAdmin) as never), operation).toBe(false)
    }
  })

  it('stores no timestamps and names no person in a count', () => {
    expect(UsageCounts.timestamps).toBe(false)
    const names = UsageCounts.fields.map((field) => ('name' in field ? field.name : null))
    expect(names).toEqual([
      'key',
      'week',
      'action',
      'periodKind',
      'periodStart',
      'subjectGrade',
      'planKey',
      'lessonKey',
      'count',
    ])
  })
})

function chunk<T>(list: T[], size: number): T[][] {
  return Array.from({ length: list.length / size }, (_, i) => list.slice(i * size, i * size + size))
}

describe('onCommit: a count waits for the caller to commit', () => {
  /** A drizzle session as `@payloadcms/drizzle` keeps it: `resolve` commits, `reject` rolls back. */
  const session = (commit: Promise<void>) => ({ resolve: () => commit, reject: () => commit })
  const source = (sessions: Record<string, unknown>, transactionID?: unknown) =>
    ({ payload: { db: { sessions } }, transactionID }) as never

  it('runs at once with no transaction', () => {
    const work = vi.fn()
    onCommit(source({}), work)
    expect(work).toHaveBeenCalledTimes(1)
  })

  it('runs only after the commit, and never after a rollback or a failed commit', async () => {
    const committed = session(Promise.resolve())
    const rolledBack = session(Promise.resolve())
    const failed = {
      resolve: () => Promise.reject(new Error('commit failed')),
      reject: () => Promise.resolve(),
    }
    const sessions = { a: committed, b: rolledBack, c: failed }
    const work = { a: vi.fn(), b: vi.fn(), c: vi.fn() }
    for (const id of ['a', 'b', 'c'] as const) onCommit(source(sessions, id), work[id])
    expect(work.a).not.toHaveBeenCalled()
    await committed.resolve()
    await rolledBack.reject()
    await failed.resolve().catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(work.a).toHaveBeenCalledTimes(1)
    expect(work.b).not.toHaveBeenCalled()
    expect(work.c).not.toHaveBeenCalled()
  })

  it('refuses a transaction id with no session, as txDb does', () => {
    expect(() => onCommit(source({}, 'gone'), vi.fn())).toThrow(/no drizzle session/)
  })
})
