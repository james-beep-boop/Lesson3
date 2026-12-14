/**
 * Usage counts (SPEC "Usage counts", issue 877): how often each lesson plan, lesson and file is
 * opened, downloaded or emailed, per WEEK, and how many different people were active. No count row
 * holds a user id, a day or a time: the week (its Monday, Africa/Nairobi) is the finest grain.
 *
 * Two tables, both Payload collections (`collections/UsageCounts.ts`):
 *   - `usage-counts`: one row per week × action × scope, kept for good;
 *   - `usage-seen`: who was active in a period that is still running, so unique users can be
 *     counted. It holds user ids, so nobody reads it through the API, and the nightly job
 *     (`jobs/usageCounts.ts`) deletes a period's rows as soon as it writes the period's final number.
 *
 * ⚑ RAW SQL FOR THE WRITES, AND WHY (the Payload-first rule's named gap). Payload has no atomic
 * increment or upsert: a find-then-update loses a count when two requests in one week race, and a
 * find-then-create makes a second row. `INSERT … ON CONFLICT ("key") DO UPDATE SET count = count + n`
 * does both in one statement. The unique `key` column (every scope column of the row, JSON-encoded)
 * exists for that conflict target, because a plain unique index treats NULL scope columns as
 * distinct.
 *
 * ⚑ A COUNT NEVER BREAKS THE ACTION. Every write runs on the pool, outside the caller's transaction
 * (a failed statement inside it would abort the caller's work), and every failure is logged and
 * swallowed. Callers inside a transaction (collection hooks) must not await the count: it waits for
 * a second pool connection while theirs is held, which under load could exhaust the pool.
 */
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { staffUser } from '../access'
import { relId } from './relId'
import { poolDb, rowsOf, type DrizzleHandle } from './txDb'

/** What is counted (the issue's table). */
export const USAGE_ACTIONS = [
  'plan-opened',
  'lesson-opened',
  'presentation-viewed',
  'download-word',
  'download-pdf',
  'download-presentation',
  'download-quick-check',
  'download-answer-key',
  'download-other',
  'emailed',
  'edit-saved',
  'forum-post',
  'favourite-added',
  'sign-in',
] as const
export type UsageAction = (typeof USAGE_ACTIONS)[number]

/** Rows the nightly job writes, and the one row that says when counting began. */
export const USAGE_NUMBERS = ['unique-users', 'unique-users-so-far', 'counting-started'] as const

/** Periods unique users are counted over. Terms come with the term dates (issue U2). */
export const USAGE_PERIODS = ['week', 'year'] as const
export type UsagePeriod = (typeof USAGE_PERIODS)[number]

/**
 * Where an action happened: the whole school, or a lesson plan (and one of its lessons). The plan's
 * subject-grade and ARES unit ID are read when the count is written, so callers pass only what they
 * already hold.
 */
export type UsageTarget = 'school' | { planId: number; lessonId?: string | null }

/** A count row's scope columns. School = all null. */
type Scope = { subjectGrade: number | null; unitId: string | null; lessonId: string | null }

// ─── Weeks and periods ─────────────────────────────────────────────────────────────────────────────

/** Africa/Nairobi is UTC+3 all year (no daylight saving), so a fixed offset is exact. */
const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

const nairobi = (at: Date) => new Date(at.getTime() + NAIROBI_OFFSET_MS)

/** The Monday (Africa/Nairobi) of the week holding `at`, as `YYYY-MM-DD`. */
export function usageWeek(at: Date): string {
  const local = nairobi(at)
  const sinceMonday = (local.getUTCDay() + 6) % 7
  return new Date(local.getTime() - sinceMonday * DAY_MS).toISOString().slice(0, 10)
}

/** The first day of the period holding `at`, as `YYYY-MM-DD`. */
export function periodStart(period: UsagePeriod, at: Date): string {
  return period === 'week' ? usageWeek(at) : `${nairobi(at).getUTCFullYear()}-01-01`
}

/** The last week of a period: the week its final unique-users number describes. */
export function lastWeekOf(period: UsagePeriod, start: string): string {
  if (period === 'week') return start
  // Midday on 31 December, Nairobi time, is safely inside the year's last day.
  return usageWeek(new Date(`${start.slice(0, 4)}-12-31T09:00:00.000Z`))
}

// ─── Keys ──────────────────────────────────────────────────────────────────────────────────────────

/** The count row's unique key: every column that tells two rows apart. */
export function countKey(row: {
  action: string
  week: string
  periodKind?: UsagePeriod | null
  periodStart?: string | null
  subjectGrade?: number | null
  unitId?: string | null
  lessonId?: string | null
}): string {
  // "Counting started" is one row for the installation, whichever week it was written in.
  if (row.action === 'counting-started') return JSON.stringify(['counting-started'])
  return JSON.stringify([
    row.action,
    row.week,
    row.periodKind ?? null,
    row.periodStart ?? null,
    row.subjectGrade ?? null,
    row.unitId ?? null,
    row.lessonId ?? null,
  ])
}

const seenKey = (period: UsagePeriod, start: string, subjectGrade: number | null, user: number) =>
  JSON.stringify([period, start, subjectGrade, user])

// ─── Recording one action ──────────────────────────────────────────────────────────────────────────

type CountRow = Scope & { key: string; week: string; action: string; count: number }

/** Each scope of these targets, with plans resolved to their subject-grade and ARES unit ID. */
async function scopesOf(payload: Payload, targets: UsageTarget[]): Promise<Scope[]> {
  const planIds = [
    ...new Set(targets.flatMap((target) => (target === 'school' ? [] : [target.planId]))),
  ]
  const { docs: plans } = planIds.length
    ? await payload.find({
        collection: 'lesson-plans',
        where: { id: { in: planIds } },
        select: { aresUnitId: true, subjectGrade: true },
        depth: 0,
        pagination: false,
        overrideAccess: true,
      })
    : { docs: [] }
  const byId = new Map(plans.map((plan) => [plan.id, plan]))
  return targets.flatMap((target): Scope[] => {
    if (target === 'school') return [{ subjectGrade: null, unitId: null, lessonId: null }]
    const plan = byId.get(target.planId)
    // A plan deleted since the action has nothing left to count against.
    if (!plan) return []
    return [
      {
        subjectGrade: relId(plan.subjectGrade),
        unitId: plan.aresUnitId ?? null,
        lessonId: target.lessonId ?? null,
      },
    ]
  })
}

/** Add `count` to each row, in one statement. Duplicate keys are merged first (Postgres refuses
 *  to update one row twice in a statement). */
async function addCounts(db: DrizzleHandle, rows: CountRow[]) {
  const merged = new Map<string, CountRow>()
  for (const row of rows) {
    const seen = merged.get(row.key)
    if (seen) seen.count += row.count
    else merged.set(row.key, { ...row })
  }
  if (!merged.size) return
  await db.execute(sql`
    INSERT INTO "usage_counts"
      ("key", "week", "action", "subject_grade", "unit_id", "lesson_id", "count")
    VALUES ${sql.join(
      [...merged.values()].map(
        (row) =>
          sql`(${row.key}, ${row.week}, ${row.action}::"enum_usage_counts_action",
               ${row.subjectGrade}, ${row.unitId}, ${row.lessonId}, ${row.count})`,
      ),
      sql`, `,
    )}
    ON CONFLICT ("key") DO UPDATE SET "count" = "usage_counts"."count" + EXCLUDED."count"
  `)
}

/** Note the user as active in the school, and in each subject-grade, for every running period. */
async function markSeen(db: DrizzleHandle, userId: number, subjectGrades: number[], at: Date) {
  const rows = USAGE_PERIODS.flatMap((period) => {
    const start = periodStart(period, at)
    return [null, ...new Set(subjectGrades)].map((subjectGrade) => ({
      key: seenKey(period, start, subjectGrade, userId),
      period,
      start,
      subjectGrade,
    }))
  })
  await db.execute(sql`
    INSERT INTO "usage_seen" ("key", "period_kind", "period_start", "subject_grade", "user")
    VALUES ${sql.join(
      rows.map(
        (row) =>
          sql`(${row.key}, ${row.period}::"enum_usage_seen_period_kind", ${row.start},
               ${row.subjectGrade}, ${userId})`,
      ),
      sql`, `,
    )}
    ON CONFLICT ("key") DO NOTHING
  `)
}

/**
 * Count one action by one user: one more on each target's weekly row, and the user marked active
 * in the school and the targets' subject-grades (sign-in: the school only). Throws on failure; the
 * request paths use {@link countUsage}, which never does.
 */
export async function recordUsage(
  payload: Payload,
  args: { action: UsageAction; targets: UsageTarget[]; userId: number; at?: Date },
): Promise<void> {
  const at = args.at ?? new Date()
  const week = usageWeek(at)
  const scopes = await scopesOf(payload, args.targets)
  const db = poolDb(payload)
  await addCounts(
    db,
    scopes.map((scope) => ({
      ...scope,
      key: countKey({ action: args.action, week, ...scope }),
      week,
      action: args.action,
      count: 1,
    })),
  )
  const subjectGrades =
    args.action === 'sign-in'
      ? []
      : scopes.flatMap(({ subjectGrade }) => (subjectGrade == null ? [] : [subjectGrade]))
  await markSeen(db, args.userId, subjectGrades, at)
}

/** Counts still being written: `usageCountsSettled` lets a test wait for the ones not awaited. */
const pending = new Set<Promise<void>>()

/**
 * Count an action for a signed-in staff user. Anyone else (signed out, a non-staff login, system work
 * with no user) is not counted. Never rejects: a failure is logged and the action goes on.
 *
 * `targets` may be a function when finding them needs a read; it runs inside the same guard, so a
 * failed read is a lost count too, never a failed action.
 *
 * Endpoints outside a transaction may await it; collection hooks (inside the caller's transaction)
 * must not (see the file header).
 */
export function countUsage(
  payload: Payload,
  user: unknown,
  action: UsageAction,
  targets: UsageTarget[] | (() => Promise<UsageTarget[]>),
): Promise<void> {
  const staff = staffUser(user)
  if (!staff) return Promise.resolve()
  const counting = (async () => {
    const list = typeof targets === 'function' ? await targets() : targets
    if (list.length) await recordUsage(payload, { action, targets: list, userId: staff.id })
  })().catch((err) => {
    payload.logger.error({ err, action }, 'Could not record a usage count')
  })
  pending.add(counting)
  void counting.finally(() => pending.delete(counting))
  return counting
}

/** Resolves when every count started so far has been written (or has failed). For tests. */
export async function usageCountsSettled(): Promise<void> {
  while (pending.size) await Promise.all([...pending])
}

/** The ARES lesson ID of a version's lesson `number`, or null (older versions have none). */
export function lessonIdAt(
  version: { lessons?: { number?: number | null; lessonId?: string | null }[] | null },
  number: number | null | undefined,
): string | null {
  if (number == null) return null
  return version.lessons?.find((lesson) => lesson.number === number)?.lessonId ?? null
}

// ─── Counting started ──────────────────────────────────────────────────────────────────────────────

/**
 * Record the week counting began, once. The screens show "–" (no data) for weeks before it and 0
 * after. Run at every start and by the nightly job; only the first write stays.
 */
export async function markCountingStarted(payload: Payload, at = new Date()): Promise<void> {
  const week = usageWeek(at)
  await poolDb(payload).execute(sql`
    INSERT INTO "usage_counts" ("key", "week", "action", "count")
    VALUES (${countKey({ action: 'counting-started', week })}, ${week},
            'counting-started'::"enum_usage_counts_action", 0)
    ON CONFLICT ("key") DO NOTHING
  `)
}

// ─── The nightly numbers ───────────────────────────────────────────────────────────────────────────

const subjectGradeOf = (value: unknown): number | null => (value == null ? null : Number(value))

/** Distinct users per scope (null = the school) among these seen rows. */
function uniqueUsers(rows: Record<string, unknown>[]): Map<number | null, number> {
  const users = new Map<number | null, Set<string>>()
  for (const row of rows) {
    const scope = subjectGradeOf(row.subject_grade)
    const set = users.get(scope) ?? new Set<string>()
    set.add(String(row.user))
    users.set(scope, set)
  }
  return new Map([...users].map(([scope, set]) => [scope, set.size]))
}

const numberRows = (
  action: 'unique-users' | 'unique-users-so-far',
  period: UsagePeriod,
  start: string,
  week: string,
  totals: Map<number | null, number>,
) =>
  [...totals].map(([subjectGrade, count]) => ({
    key: countKey({ action, week, periodKind: period, periodStart: start, subjectGrade }),
    week,
    action,
    period,
    start,
    subjectGrade,
    count,
  }))

async function writeNumbers(
  db: DrizzleHandle,
  rows: ReturnType<typeof numberRows>,
  onConflict: 'add' | 'replace',
) {
  if (!rows.length) return
  await db.execute(sql`
    INSERT INTO "usage_counts"
      ("key", "week", "action", "period_kind", "period_start", "subject_grade", "count")
    VALUES ${sql.join(
      rows.map(
        (row) =>
          sql`(${row.key}, ${row.week}, ${row.action}::"enum_usage_counts_action",
               ${row.period}::"enum_usage_counts_period_kind", ${row.start}, ${row.subjectGrade},
               ${row.count})`,
      ),
      sql`, `,
    )}
    ON CONFLICT ("key") DO UPDATE SET "count" = ${
      onConflict === 'add' ? sql`"usage_counts"."count" + EXCLUDED."count"` : sql`EXCLUDED."count"`
    }
  `)
}

export type UsagePeriodReport = { closed: string[]; soFar: string[] }

/**
 * The nightly pass. For every period in the seen list:
 *   - ended (it started before the running period of its kind): write its final unique-users
 *     numbers and delete its seen rows, in one transaction. A server that was off closes every
 *     period it missed on its first run.
 *   - running: write "unique users so far", tagged with this week, replacing tonight's earlier
 *     number for the same week.
 *
 * `transaction` runs its callback with a handle bound to one database transaction (the job passes
 * Payload's). A final number is ADDED to any already stored: rows marked seen after a period closed
 * (a request racing the close) then count too, rather than replacing the closed total.
 */
export async function closeUsagePeriods(
  payload: Payload,
  transaction: (work: (db: DrizzleHandle) => Promise<void>) => Promise<void>,
  now = new Date(),
): Promise<UsagePeriodReport> {
  await markCountingStarted(payload, now)
  const db = poolDb(payload)
  const report: UsagePeriodReport = { closed: [], soFar: [] }
  const periods = rowsOf(
    await db.execute(sql`
      SELECT DISTINCT "period_kind", "period_start" FROM "usage_seen"
      ORDER BY "period_kind", "period_start"
    `),
  ).map((row) => ({ period: row.period_kind as UsagePeriod, start: String(row.period_start) }))
  const thisWeek = usageWeek(now)

  for (const { period, start } of periods) {
    const label = `${period} ${start}`
    if (start < periodStart(period, now)) {
      await transaction(async (tx) => {
        const seen = rowsOf(
          await tx.execute(sql`
            DELETE FROM "usage_seen" WHERE "period_kind" = ${period} AND "period_start" = ${start}
            RETURNING "subject_grade", "user"
          `),
        )
        const rows = numberRows(
          'unique-users',
          period,
          start,
          lastWeekOf(period, start),
          uniqueUsers(seen),
        )
        await writeNumbers(tx, rows, 'add')
      })
      report.closed.push(label)
    } else {
      const seen = rowsOf(
        await db.execute(sql`
          SELECT "subject_grade", "user" FROM "usage_seen"
          WHERE "period_kind" = ${period} AND "period_start" = ${start}
        `),
      )
      await writeNumbers(
        db,
        numberRows('unique-users-so-far', period, start, thisWeek, uniqueUsers(seen)),
        'replace',
      )
      report.soFar.push(label)
    }
  }
  return report
}
