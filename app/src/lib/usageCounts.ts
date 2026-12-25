/**
 * Usage counts (SPEC "Usage counts", issue 877): how often each lesson plan, lesson and file is
 * opened, downloaded or emailed, per WEEK, and how many different people were active. No count row
 * holds a user id, a day or a time: the week (its Monday, Africa/Nairobi) is the finest grain.
 *
 * Two tables, both Payload collections (`collections/UsageCounts.ts`):
 *   - `usage-counts`: one row per week × action × scope, kept for good;
 *   - `usage-seen`: who was active in a period that is still running, and the first week they were,
 *     so unique users can be counted. It holds user ids, so nobody reads it through the API, and the
 *     nightly job (`jobs/usageCounts.ts`) deletes a period's rows as soon as it writes the period's
 *     final numbers.
 *
 * ⚑ RAW SQL FOR THE WRITES, AND WHY (the Payload-first rule's named gap). Payload has no atomic
 * increment or upsert: a find-then-update loses a count when two requests in one week race, and a
 * find-then-create makes a second row. `INSERT … ON CONFLICT ("key") DO UPDATE SET count = count + n`
 * does both in one statement. The unique `key` column (every scope column of the row, JSON-encoded)
 * exists for that conflict target, because a plain unique index treats NULL scope columns as
 * distinct. The same gap covers the advisory lock that keeps a late action out of a closed period.
 *
 * ⚑ A COUNT NEVER BREAKS THE ACTION. Every write runs on the pool, outside the caller's transaction
 * (a failed statement inside it would abort the caller's work), and every failure is logged and
 * swallowed. Callers inside a transaction (collection hooks, sign-ins) use `countUsageOnCommit`:
 * the count starts only after that transaction commits, so a rolled-back action is never counted and
 * no count waits for a second pool connection while the caller's is held.
 */
import { sql } from '@payloadcms/db-postgres'
import type { CollectionAfterLoginHook, Payload, PayloadRequest } from 'payload'

import { staffUser } from '../access'
import { lessonKeysAt, type DocumentSnapshot } from './derivedLessonEffects'
import { relId } from './relId'
import { mondayOf, nairobiDay, readTermsInUse, termAt, type Term } from './termDates'
import {
  ADVISORY_LOCKS,
  onCommit,
  poolDb,
  poolTransaction,
  rowsOf,
  type DrizzleHandle,
} from './txDb'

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

/**
 * Periods unique users are counted over. A term's `periodStart` is its key (`2026-T3`, `termKey`),
 * not its first day, so a school's correction to a running term never splits its numbers.
 */
export const USAGE_PERIODS = ['week', 'year', 'term'] as const
type UsagePeriod = (typeof USAGE_PERIODS)[number]

/**
 * Where an action happened: the whole school, or a lesson plan (and one of its lessons, by its lesson
 * key: see {@link lessonKeyAt}). The plan's subject-grade and key are read when the count is written,
 * so callers pass only what they already hold.
 */
export type UsageTarget = 'school' | { planId: number; lessonKey?: string | null }

/** A count row's scope columns. School = all null. */
type Scope = { subjectGrade: number | null; planKey: string | null; lessonKey: string | null }

// ─── Plans and lessons ─────────────────────────────────────────────────────────────────────────────

/**
 * A plan's key in the counts: `ares:<unitId>` when ARES gave it one, else `plan:<id>` (this
 * installation's own id), so two plans without an ARES ID never share a row.
 */
export const planKeyOf = (plan: { id: number; aresUnitId?: string | null }): string =>
  plan.aresUnitId ? `ares:${plan.aresUnitId}` : `plan:${plan.id}`

/**
 * A lesson's key in the counts: the key the repository already tracks a lesson by across versions
 * (`lessonKeysAt`): `ares:<lessonId>` when ARES gave it one, else its local key. Supporting files store
 * the same key (`lessonKey`), so their downloads land on the same row. Null for an unknown number.
 * The version needs `lessons` (id, lessonId, number, title) and `lessonKeys`.
 */
export function lessonKeyAt(version: DocumentSnapshot, number: number | null | undefined) {
  if (number == null) return null
  const index = version.lessons?.findIndex((lesson) => lesson.number === number) ?? -1
  return index < 0 ? null : (lessonKeysAt(version, index)[0] ?? null)
}

/**
 * The action a supporting file's download counts as, by its kind. Presentation pictures are build
 * inputs, not something a teacher downloads: null, never counted. Every other kind without its own
 * action is `download-other`.
 */
export function supportingFileAction(kind: string): UsageAction | null {
  if (kind === 'deck-art') return null
  if (kind === 'quick-check') return 'download-quick-check'
  if (kind === 'answer-key') return 'download-answer-key'
  return 'download-other'
}

// ─── Weeks and periods ─────────────────────────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000

/** The Monday (Africa/Nairobi) of the week holding `at`, as `YYYY-MM-DD`. */
export const usageWeek = (at: Date): string => mondayOf(nairobiDay(at))

/** The week after `week` (both `YYYY-MM-DD` Mondays). */
const nextWeek = (week: string) =>
  new Date(Date.parse(`${week}T00:00:00Z`) + 7 * DAY_MS).toISOString().slice(0, 10)

/**
 * The periods running at `at`, each with its `periodStart`: the week's Monday, the year's 1 January,
 * and the running term's key (none during a holiday or where term dates are not set).
 */
export function runningPeriods(at: Date, terms: readonly Term[]) {
  const day = nairobiDay(at)
  const term = termAt(terms, day)
  return [
    { period: 'week' as const, start: mondayOf(day) },
    { period: 'year' as const, start: `${day.slice(0, 4)}-01-01` },
    ...(term.status === 'running' ? [{ period: 'term' as const, start: term.term.key }] : []),
  ]
}

/**
 * The last week of a period: the week its final unique-users number describes. A term's comes from
 * its dates in use (null for a term the dates no longer list).
 */
export function lastWeekOf(
  period: UsagePeriod,
  start: string,
  terms: readonly Term[],
): string | null {
  if (period === 'week') return start
  if (period === 'year') return mondayOf(`${start.slice(0, 4)}-12-31`)
  const term = terms.find((row) => row.key === start)
  return term ? mondayOf(term.end) : null
}

/** Whether a period has ended by `day` (`YYYY-MM-DD`, Nairobi). */
function periodEnded(period: UsagePeriod, start: string, day: string, terms: readonly Term[]) {
  if (period === 'week') return start < mondayOf(day)
  if (period === 'year') return start.slice(0, 4) < day.slice(0, 4)
  const term = terms.find((row) => row.key === start)
  return Boolean(term && term.end < day)
}

// ─── Keys ──────────────────────────────────────────────────────────────────────────────────────────

/** The count row's unique key: every column that tells two rows apart. */
export function countKey(row: {
  action: string
  week: string
  periodKind?: UsagePeriod | null
  periodStart?: string | null
  subjectGrade?: number | null
  planKey?: string | null
  lessonKey?: string | null
}): string {
  // "Counting started" is one row for the installation, whichever week it was written in.
  if (row.action === 'counting-started') return JSON.stringify(['counting-started'])
  // ⚑ A term's final number leaves its week out of the key. A school's correction can move a term's
  // last week, and the key must not: it is how a late action finds the term closed
  // ({@link closedKey}), whichever dates that action read.
  if (row.action === 'unique-users' && row.periodKind === 'term') {
    return JSON.stringify([
      row.action,
      row.periodKind,
      row.periodStart ?? null,
      row.subjectGrade ?? null,
    ])
  }
  return JSON.stringify([
    row.action,
    row.week,
    row.periodKind ?? null,
    row.periodStart ?? null,
    row.subjectGrade ?? null,
    row.planKey ?? null,
    row.lessonKey ?? null,
  ])
}

/**
 * The key of a period's final school-wide unique-users row. Closing a period always writes it (every
 * seen user is seen in the school), so its presence means "this period is closed". It needs no term
 * dates: a week's and a year's last week are fixed, and a term's key has no week (see
 * {@link countKey}).
 */
export const closedKey = (period: UsagePeriod, start: string) =>
  countKey({
    action: 'unique-users',
    week: period === 'term' ? '' : lastWeekOf(period, start, [])!,
    periodKind: period,
    periodStart: start,
    subjectGrade: null,
  })

const seenKey = (period: UsagePeriod, start: string, subjectGrade: number | null, user: number) =>
  JSON.stringify([period, start, subjectGrade, user])

// ─── The database ──────────────────────────────────────────────────────────────────────────────────

/**
 * ⚑ THE SEEN-LIST LOCK. Marking a user seen holds `usagePeriods` shared, and checks the period is not
 * closed; closing a period holds it alone while it deletes the seen list and writes the final numbers.
 * So an action racing the close either lands before it (and is in the final number) or sees the
 * period closed and adds nothing: it can never recreate a closed period's seen list.
 */
const lockPeriods = (tx: DrizzleHandle, mode: 'shared' | 'alone') => {
  const { classifier, key } = ADVISORY_LOCKS.usagePeriods
  return tx.execute(
    mode === 'shared'
      ? sql`SELECT pg_advisory_xact_lock_shared(${classifier}, ${key})`
      : sql`SELECT pg_advisory_xact_lock(${classifier}, ${key})`,
  )
}

// ─── Recording one action ──────────────────────────────────────────────────────────────────────────

/** The forum post an action counts, so that withdrawing it can take exactly that count back. */
type CountedPost = { table: 'discussion_topics' | 'discussion_replies'; id: number }

type CountRow = Scope & { key: string; week: string; action: string; count: number }

/** Each scope of these targets, with plans resolved to their subject-grade and plan key. */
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
    if (target === 'school') return [{ subjectGrade: null, planKey: null, lessonKey: null }]
    const plan = byId.get(target.planId)
    // A plan deleted since the action has nothing left to count against.
    if (!plan) return []
    return [
      {
        subjectGrade: relId(plan.subjectGrade),
        planKey: planKeyOf(plan),
        lessonKey: target.lessonKey ?? null,
      },
    ]
  })
}

/** Add `count` to each row, in one statement. Duplicate keys are merged first (Postgres refuses
 *  to update one row twice in a statement). Also used by `scripts/make-big-school.ts` to write two
 *  years of test counts. */
export async function addCounts(db: DrizzleHandle, rows: CountRow[]) {
  const merged = new Map<string, CountRow>()
  for (const row of rows) {
    const seen = merged.get(row.key)
    if (seen) seen.count += row.count
    else merged.set(row.key, { ...row })
  }
  if (!merged.size) return
  await db.execute(sql`
    INSERT INTO "usage_counts"
      ("key", "week", "action", "subject_grade", "plan_key", "lesson_key", "count")
    VALUES ${sql.join(
      [...merged.values()].map(
        (row) =>
          sql`(${row.key}, ${row.week}, ${row.action}::"enum_usage_counts_action",
               ${row.subjectGrade}, ${row.planKey}, ${row.lessonKey}, ${row.count})`,
      ),
      sql`, `,
    )}
    ON CONFLICT ("key") DO UPDATE SET "count" = "usage_counts"."count" + EXCLUDED."count"
  `)
}

/**
 * Note the user as active in the school, and in each subject-grade, for every running period, with
 * the week they were first seen in it: of two writes for one person, the earlier week stays, whichever
 * finishes first (a Sunday-night action can land after Monday's). Skips a period already closed (see
 * {@link lockPeriods}).
 */
async function markSeen(payload: Payload, userId: number, subjectGrades: number[], at: Date) {
  const week = usageWeek(at)
  const terms = await readTermsInUse(payload)
  const rows = runningPeriods(at, terms).flatMap(({ period, start }) => {
    const closed = closedKey(period, start)
    return [null, ...new Set(subjectGrades)].map((subjectGrade) => ({
      key: seenKey(period, start, subjectGrade, userId),
      period,
      start,
      subjectGrade,
      closed,
    }))
  })
  await poolTransaction(payload, async (tx) => {
    await lockPeriods(tx, 'shared')
    await tx.execute(sql`
      INSERT INTO "usage_seen"
        ("key", "period_kind", "period_start", "subject_grade", "user", "first_week")
      SELECT "v"."key", "v"."period"::"enum_usage_seen_period_kind", "v"."start", "v"."sg",
             "v"."user", "v"."week"
      FROM (VALUES ${sql.join(
        rows.map(
          (row) =>
            sql`(${row.key}::varchar, ${row.period}::varchar, ${row.start}::varchar,
                 ${row.subjectGrade}::numeric, ${userId}::numeric, ${week}::varchar,
                 ${row.closed}::varchar)`,
        ),
        sql`, `,
      )}) AS "v"("key", "period", "start", "sg", "user", "week", "closed")
      WHERE NOT EXISTS (SELECT 1 FROM "usage_counts" WHERE "usage_counts"."key" = "v"."closed")
      ON CONFLICT ("key") DO UPDATE
        SET "first_week" = LEAST("usage_seen"."first_week", EXCLUDED."first_week")
    `)
  })
}

/**
 * Count one action by one user: one more on each target's weekly row, and the user marked active
 * in the school and the targets' subject-grades (sign-in: the school only). Throws on failure; the
 * request paths use {@link countUsage}, which never does.
 */
export async function recordUsage(
  payload: Payload,
  args: {
    action: UsageAction
    targets: UsageTarget[]
    userId: number
    at?: Date
    /** For `forum-post`, with its one target. */
    post?: CountedPost
  },
): Promise<void> {
  const at = args.at ?? new Date()
  const week = usageWeek(at)
  const scopes = await scopesOf(payload, args.targets)
  const counted: CountRow[] = scopes.map((scope) => ({
    ...scope,
    key: countKey({ action: args.action, week, ...scope }),
    week,
    action: args.action,
    count: 1,
  }))
  const rows: CountRow[] = [
    ...counted,
    // "Counting started" exists before any count it covers: adding 0 writes it only when it is
    // missing (a new installation, or a copied school just started fresh), and never moves it.
    {
      key: countKey({ action: 'counting-started', week }),
      week,
      action: 'counting-started',
      subjectGrade: null,
      planKey: null,
      lessonKey: null,
      count: 0,
    },
  ]
  const { post } = args
  if (post && counted[0]) {
    // ⚑ THE POST KEEPS THE KEY OF THE ROW IT WAS COUNTED ON, written with the count in one transaction.
    // Its plan can be deleted later and it can be counted in the week after it was written, so the key
    // cannot be worked out again. The UPDATE waits for a withdrawal holding the post's row: a post
    // withdrawn before its count is written is never counted.
    const { key } = counted[0]
    await poolTransaction(payload, async (tx) => {
      const [stamped] = rowsOf(
        await tx.execute(sql`
          UPDATE ${sql.raw(`"${post.table}"`)} SET "usage_key" = ${key}
           WHERE "id" = ${post.id} AND "withdrawn_at" IS NULL
          RETURNING "id"`),
      )
      if (stamped) await addCounts(tx, rows)
    })
  } else {
    await addCounts(poolDb(payload), rows)
  }
  const subjectGrades =
    args.action === 'sign-in'
      ? []
      : scopes.flatMap(({ subjectGrade }) => (subjectGrade == null ? [] : [subjectGrade]))
  await markSeen(payload, args.userId, subjectGrades, at)
}

/**
 * Take one forum post its author withdrew (issue 1235) off the count row it was added to: `key` is the
 * post's own `usageKey`, read under the lock that withdrew it. The author still counts as active that
 * week. Never rejects, like {@link countUsage}.
 */
export async function uncountPost(payload: Payload, key: string): Promise<void> {
  try {
    await poolDb(payload).execute(sql`
      UPDATE "usage_counts" SET "count" = "count" - 1 WHERE "key" = ${key} AND "count" > 0`)
  } catch (err) {
    payload.logger.error({ err, key }, 'Could not take back a usage count')
  }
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
 * Endpoints outside a transaction may await it; code inside the caller's transaction uses
 * {@link countUsageOnCommit} instead.
 */
export function countUsage(
  payload: Payload,
  user: unknown,
  action: UsageAction,
  targets: UsageTarget[] | (() => Promise<UsageTarget[]>),
  post?: CountedPost,
): Promise<void> {
  const staff = staffUser(user)
  if (!staff) return Promise.resolve()
  const counting = (async () => {
    const list = typeof targets === 'function' ? await targets() : targets
    if (list.length) await recordUsage(payload, { action, targets: list, userId: staff.id, post })
  })().catch((err) => {
    payload.logger.error({ err, action }, 'Could not record a usage count')
  })
  pending.add(counting)
  void counting.finally(() => pending.delete(counting))
  return counting
}

/** Request context flag for a Payload login that signs nobody in (the password re-check). */
export const NOT_A_SIGN_IN = 'usageNotASignIn'

/**
 * The users collection's `afterLogin` hook: a sign-in, counted for the school only. Payload runs it
 * for every session it issues (sign-in, password reset, the school's first registration), so each
 * counts. The teacher first sign-in issues its session itself and counts there. Not awaited: it runs
 * inside the login's transaction.
 */
export const countSignIn: CollectionAfterLoginHook = ({ collection, context, req, user }) => {
  if (!context?.[NOT_A_SIGN_IN]) {
    countUsageOnCommit(req, { id: user.id, collection: collection.slug }, 'sign-in', ['school'])
  }
  return user
}

/**
 * {@link countUsage} for code inside the caller's transaction (collection hooks, a sign-in): the count
 * starts only once that transaction commits (`onCommit`), so an action that rolls back is never
 * counted. Returns at once and never throws.
 */
export function countUsageOnCommit(
  req: PayloadRequest,
  user: unknown,
  action: UsageAction,
  targets: UsageTarget[] | (() => Promise<UsageTarget[]>),
  post?: CountedPost,
): void {
  if (!staffUser(user)) return
  try {
    onCommit(req, () => void countUsage(req.payload, user, action, targets, post))
  } catch (err) {
    req.payload.logger.error({ err, action }, 'Could not record a usage count')
  }
}

/** Resolves when every count started so far has been written (or has failed). For tests. */
export async function usageCountsSettled(): Promise<void> {
  while (pending.size) await Promise.all([...pending])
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

type SeenRow = { subjectGrade: number | null; firstWeek: string }

const seenRowsOf = (result: unknown): SeenRow[] =>
  rowsOf(result).map((row) => ({
    subjectGrade: row.subject_grade == null ? null : Number(row.subject_grade),
    firstWeek: String(row.first_week),
  }))

type NumberRow = {
  key: string
  week: string
  action: 'unique-users' | 'unique-users-so-far'
  period: UsagePeriod
  start: string
  subjectGrade: number | null
  count: number
}

/**
 * The period's unique-users numbers from its seen rows (one row per scope and user): "so far" for
 * every week from the scope's first active week to `until`, counting each user from the week they
 * were first seen, and, when `final`, the period's final number. Because the seen list keeps each
 * user's first week, every weekly number is exact whenever it is computed: a late run (Monday's, or
 * the first after the server was off) still writes the right number for each earlier week.
 */
export function periodNumbers(
  period: UsagePeriod,
  start: string,
  seen: SeenRow[],
  until: string,
  final: boolean,
): NumberRow[] {
  const byScope = new Map<number | null, string[]>()
  for (const row of seen) {
    const weeks = byScope.get(row.subjectGrade) ?? []
    weeks.push(row.firstWeek)
    byScope.set(row.subjectGrade, weeks)
  }
  const row = (
    action: NumberRow['action'],
    week: string,
    subjectGrade: number | null,
    count: number,
  ): NumberRow => ({
    key: countKey({ action, week, periodKind: period, periodStart: start, subjectGrade }),
    week,
    action,
    period,
    start,
    subjectGrade,
    count,
  })
  return [...byScope].flatMap(([subjectGrade, weeks]) => {
    weeks.sort()
    const rows: NumberRow[] = []
    let seenSoFar = 0
    for (let week = weeks[0]!; week <= until; week = nextWeek(week)) {
      while (seenSoFar < weeks.length && weeks[seenSoFar]! <= week) seenSoFar++
      rows.push(row('unique-users-so-far', week, subjectGrade, seenSoFar))
    }
    if (final) rows.push(row('unique-users', until, subjectGrade, weeks.length))
    return rows
  })
}

/** Write these numbers, replacing any stored for the same key. In slices, to stay well under
 *  Postgres's limit on statement parameters. */
async function writeNumbers(db: DrizzleHandle, rows: NumberRow[]) {
  for (let from = 0; from < rows.length; from += 1000) {
    await db.execute(sql`
      INSERT INTO "usage_counts"
        ("key", "week", "action", "period_kind", "period_start", "subject_grade", "count")
      VALUES ${sql.join(
        rows.slice(from, from + 1000).map(
          (row) =>
            sql`(${row.key}, ${row.week}, ${row.action}::"enum_usage_counts_action",
                   ${row.period}::"enum_usage_counts_period_kind", ${row.start}, ${row.subjectGrade},
                   ${row.count})`,
        ),
        sql`, `,
      )}
      ON CONFLICT ("key") DO UPDATE SET "count" = EXCLUDED."count"
    `)
  }
}

export type UsagePeriodReport = { closed: string[]; soFar: string[] }

/**
 * The nightly pass. For every period in the seen list:
 *   - ended (a week or year once the next one started; a term after its last day, by the term
 *     dates in use): write its final numbers (the weekly "so far" numbers up to its last week, and
 *     the final unique-users number) and delete its seen rows, in one transaction holding the seen-list lock alone. A server that was off closes
 *     every period it missed on its first run.
 *   - running: write "unique users so far" for each of its weeks up to this one.
 *
 * Every number replaces the one stored for its key, so running again changes nothing.
 */
export async function closeUsagePeriods(
  payload: Payload,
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
  const today = nairobiDay(now)
  const terms = await readTermsInUse(payload)

  for (const { period, start } of periods) {
    const label = `${period} ${start}`
    const lastWeek = lastWeekOf(period, start, terms)
    if (!lastWeek) {
      // A term the dates no longer list (shipped dates only grow, so this should not happen): keep
      // its seen list and say so, rather than guess when it ended.
      payload.logger.error({ period, start }, 'Usage counts: no dates for this term; not closed')
      continue
    }
    if (periodEnded(period, start, today, terms)) {
      await poolTransaction(payload, async (tx) => {
        await lockPeriods(tx, 'alone')
        const seen = seenRowsOf(
          await tx.execute(sql`
            DELETE FROM "usage_seen" WHERE "period_kind" = ${period} AND "period_start" = ${start}
            RETURNING "subject_grade", "first_week"
          `),
        )
        await writeNumbers(tx, periodNumbers(period, start, seen, lastWeek, true))
      })
      report.closed.push(label)
    } else {
      const seen = seenRowsOf(
        await db.execute(sql`
          SELECT "subject_grade", "first_week" FROM "usage_seen"
          WHERE "period_kind" = ${period} AND "period_start" = ${start}
        `),
      )
      const until = thisWeek < lastWeek ? thisWeek : lastWeek
      await writeNumbers(db, periodNumbers(period, start, seen, until, false))
      report.soFar.push(label)
    }
  }
  return report
}
