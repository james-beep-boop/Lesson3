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
import {
  countKey,
  countUsage,
  lastWeekOf,
  lessonIdAt,
  periodStart,
  recordUsage,
  usageWeek,
} from '../../src/lib/usageCounts'

const dialect = new PgDialect()

function stubPayload(plans: { id: number; aresUnitId?: string | null; subjectGrade: number }[]) {
  const statements: { sql: string; params: unknown[] }[] = []
  const payload = {
    find: vi.fn(async () => ({ docs: plans })),
    db: {
      drizzle: {
        execute: vi.fn(async (query: never) => {
          statements.push(dialect.sqlToQuery(query))
          return { rows: [] }
        }),
      },
    },
    logger: { error: vi.fn() },
  }
  return { payload: payload as unknown as Payload & typeof payload, statements }
}

const staff = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  collection: 'users',
  ...extra,
})

describe('weeks and periods', () => {
  it('starts the week on Monday in Africa/Nairobi (UTC+3)', () => {
    expect(usageWeek(new Date('2026-12-16T12:00:00Z'))).toBe('2026-12-14')
    // Sunday 23:59:59 in Nairobi is still the old week; Monday 00:00 is the new one.
    expect(usageWeek(new Date('2026-12-13T20:59:59Z'))).toBe('2026-12-07')
    expect(usageWeek(new Date('2026-12-13T21:00:00Z'))).toBe('2026-12-14')
    // A week can start in the year before.
    expect(usageWeek(new Date('2027-01-01T09:00:00Z'))).toBe('2026-12-28')
  })

  it('starts each period on its first day, in Nairobi', () => {
    expect(periodStart('week', new Date('2026-12-16T12:00:00Z'))).toBe('2026-12-14')
    expect(periodStart('year', new Date('2026-12-31T20:59:00Z'))).toBe('2026-01-01')
    expect(periodStart('year', new Date('2026-12-31T21:00:00Z'))).toBe('2027-01-01')
  })

  it('names the last week a period covers', () => {
    expect(lastWeekOf('week', '2026-12-14')).toBe('2026-12-14')
    expect(lastWeekOf('year', '2026-01-01')).toBe('2026-12-28')
    expect(lastWeekOf('year', '2028-01-01')).toBe('2028-12-25')
  })
})

describe('count keys', () => {
  it('tell every scope apart, and keep one "counting started" row', () => {
    const base = { action: 'plan-opened', week: '2026-12-14' }
    const keys = [
      countKey(base),
      countKey({ ...base, subjectGrade: 1 }),
      countKey({ ...base, subjectGrade: 1, unitId: 'U' }),
      countKey({ ...base, subjectGrade: 1, unitId: 'U', lessonId: 'L' }),
      countKey({ ...base, subjectGrade: 1, unitId: 'U|L' }),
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

describe('recording one action', () => {
  const at = new Date('2026-12-16T12:00:00Z')

  it('writes the plan and lesson scope with no user id, and marks the user seen', async () => {
    const { payload, statements } = stubPayload([{ id: 5, aresUnitId: 'UNIT', subjectGrade: 7 }])
    await recordUsage(payload, {
      action: 'download-presentation',
      targets: [{ planId: 5, lessonId: 'L1' }],
      userId: 4242,
      at,
    })
    const [counts, seen] = statements
    expect(counts!.sql).toContain('INSERT INTO "usage_counts"')
    expect(counts!.sql).toContain('"count" = "usage_counts"."count" + EXCLUDED."count"')
    expect(counts!.params).toEqual([
      countKey({
        action: 'download-presentation',
        week: '2026-12-14',
        subjectGrade: 7,
        unitId: 'UNIT',
        lessonId: 'L1',
      }),
      '2026-12-14',
      'download-presentation',
      7,
      'UNIT',
      'L1',
      1,
    ])
    expect(counts!.params).not.toContain(4242)
    expect(seen!.sql).toContain('INSERT INTO "usage_seen"')
    expect(seen!.sql).toContain('DO NOTHING')
    // School and subject-grade, for the week and the year.
    const seenRows = chunk(seen!.params, 5)
    expect(seenRows.map(([, period, start, sg, user]) => [period, start, sg, user])).toEqual([
      ['week', '2026-12-14', null, 4242],
      ['week', '2026-12-14', 7, 4242],
      ['year', '2026-01-01', null, 4242],
      ['year', '2026-01-01', 7, 4242],
    ])
  })

  it('counts a sign-in for the school only', async () => {
    const { payload, statements } = stubPayload([])
    await recordUsage(payload, { action: 'sign-in', targets: ['school'], userId: 9, at })
    expect(payload.find).not.toHaveBeenCalled()
    const [counts, seen] = statements
    expect(counts!.params.slice(1)).toEqual(['2026-12-14', 'sign-in', null, null, null, 1])
    expect(chunk(seen!.params, 5).map(([, , , sg]) => sg)).toEqual([null, null])
  })

  it('merges repeated scopes into one row before writing (a ZIP of lessons without IDs)', async () => {
    const { payload, statements } = stubPayload([{ id: 5, aresUnitId: null, subjectGrade: 7 }])
    await recordUsage(payload, {
      action: 'download-presentation',
      targets: [{ planId: 5 }, { planId: 5, lessonId: null }, { planId: 5, lessonId: 'L2' }],
      userId: 1,
      at,
    })
    const rows = chunk(statements[0]!.params, 7)
    expect(rows.map((row) => [row[5], row[6]])).toEqual([
      [null, 2],
      ['L2', 1],
    ])
  })

  it('skips a plan deleted since the action', async () => {
    const { payload, statements } = stubPayload([])
    await recordUsage(payload, { action: 'plan-opened', targets: [{ planId: 5 }], userId: 1, at })
    expect(statements[0]!.sql).not.toContain('usage_counts')
    expect(chunk(statements[0]!.params, 5).map(([, , , sg]) => sg)).toEqual([null, null])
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
    expect(payload.db.drizzle.execute).toHaveBeenCalledTimes(2)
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

describe('lessonIdAt', () => {
  it('finds the ARES lesson ID by lesson number, or null', () => {
    const version = { lessons: [{ number: 1, lessonId: 'A' }, { number: 2 }] }
    expect(lessonIdAt(version, 1)).toBe('A')
    expect(lessonIdAt(version, 2)).toBeNull()
    expect(lessonIdAt(version, 3)).toBeNull()
    expect(lessonIdAt(version, null)).toBeNull()
    expect(lessonIdAt({}, 1)).toBeNull()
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
      'unitId',
      'lessonId',
      'count',
    ])
  })
})

function chunk<T>(list: T[], size: number): T[][] {
  return Array.from({ length: list.length / size }, (_, i) => list.slice(i * size, i * size + size))
}
