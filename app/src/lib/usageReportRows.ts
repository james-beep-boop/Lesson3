/**
 * The Usage report's numbers, added up by Postgres (issue 1020).
 *
 * ⚑ RAW SQL, AND WHY (the Payload-first rule's named gap). Payload's Local API has no SUM or
 * GROUP BY, so the report used to read every weekly row through it and add them up in JavaScript:
 * 3.85 s for two years of a big school's rows, and more every week. These statements return one row
 * per column, subject-grade, action and week (the charts need the week) instead.
 *
 * ⚑ RAW SQL SKIPS THE COLLECTION'S READ RULE. `readUsageReport` checks `canReadUsageCounts` before
 * it calls anything here. Every reader of `usage-counts` may read every row, so nothing narrower
 * is lost.
 */
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { poolTransaction, rowsOf } from './txDb'
import { USAGE_ACTIONS, type UsageAction } from './usageCounts'
import type { ReportPeriod } from './usageReportPeriods'

/**
 * A report column with counts: its index in the report, its counted weeks (none before counting
 * began) and the period start of its unique-users numbers.
 */
export type CountedColumn = {
  index: number
  firstWeek: string
  lastWeek: string
  uniqueStart: string | null
}

export type UsageRows = {
  /** The week counting began (its Monday), if it has. */
  started: string | undefined
  /** Each action's count in a column, per subject-grade (null for school rows) and week. */
  totals: {
    column: number
    subjectGrade: number | null
    action: UsageAction
    week: string
    count: number
  }[]
  /** The first column's counts per plan, lesson key (null for the whole plan) and action. */
  lessons: {
    subjectGrade: number
    planKey: string
    lessonKey: string | null
    action: UsageAction
    count: number
  }[]
  /**
   * A column's unique-users number for each counted week, per subject-grade (null for the school):
   * the final number where a week has one, else the live or stored so-far number. Also the newest
   * number up to its last week (`newest`), which may be older than its first week.
   */
  unique: {
    column: number
    subjectGrade: number | null
    week: string
    count: number
    newest: boolean
  }[]
}

const LESSON_ACTIONS = USAGE_ACTIONS.filter(
  (action) => action === 'lesson-opened' || action === 'emailed' || action.startsWith('download-'),
)

const list = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )

const gradeOf = (value: unknown) => (value == null ? null : Number(value))

/**
 * The report's counts, none from before counting began. `columnsFor` gets the week counting began
 * and names the columns to count. The first column also gets the per-lesson counts behind the
 * unused list and the charts' lessons.
 *
 * ⚑ ONE SNAPSHOT. Every statement runs in one read-only REPEATABLE READ transaction, so all of
 * them see the same rows, as the old single read did: a download that commits in between can never
 * show in the lesson list but not in the totals.
 */
export function readUsageRows(
  payload: Payload,
  period: ReportPeriod,
  columnsFor: (started: string) => CountedColumn[],
): Promise<UsageRows> {
  return poolTransaction(payload, async (db) => {
    await db.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`)
    const [start] = rowsOf(
      await db.execute(sql`
        SELECT MIN("week") AS "week" FROM "usage_counts" WHERE "action" = 'counting-started'
      `),
    )
    const started = start?.week == null ? undefined : String(start.week)
    const columns = started ? columnsFor(started) : []
    if (!started || !columns.length) return { started, totals: [], lessons: [], unique: [] }
    const weeks = sql.join(
      columns.map(
        ({ index, firstWeek, lastWeek }) =>
          sql`(${index}::integer, ${firstWeek}::varchar, ${lastWeek}::varchar)`,
      ),
      sql`, `,
    )
    const withUnique = columns.filter((column) => column.uniqueStart)
    const first = columns[0]!.index === 0 ? columns[0] : undefined
    const totals = await db.execute(sql`
      WITH "columns" ("i", "first_week", "last_week") AS (VALUES ${weeks})
      SELECT c."i", u."subject_grade", u."action", u."week", SUM(u."count") AS "count"
      FROM "usage_counts" u
      JOIN "columns" c ON u."week" BETWEEN c."first_week" AND c."last_week"
      WHERE u."action"::text IN (${list(USAGE_ACTIONS)})
      GROUP BY c."i", u."subject_grade", u."action", u."week"
    `)
    // A row counted 0 says nothing about a lesson's use, so it never marks one used or opened.
    const lessons = first
      ? await db.execute(sql`
          SELECT "subject_grade", "plan_key", "lesson_key", "action", SUM("count") AS "count"
          FROM "usage_counts"
          WHERE "action"::text IN (${list(LESSON_ACTIONS)})
            AND "week" BETWEEN ${first.firstWeek} AND ${first.lastWeek}
            AND "subject_grade" IS NOT NULL AND "plan_key" <> '' AND "count" > 0
          GROUP BY "subject_grade", "plan_key", "lesson_key", "action"
        `)
      : []
    // The seen key gives one row per user and scope. Count those rows for the first column as of
    // its last week, without returning any user ids. In the same week a final number wins over
    // the live count, which wins over a stored so-far number. For the table, the newest week wins.
    const unique = withUnique.length
      ? await db.execute(sql`
          WITH "columns" ("i", "first_week", "last_week", "start") AS (VALUES ${sql.join(
            withUnique.map(
              ({ index, firstWeek, lastWeek, uniqueStart }) =>
                sql`(${index}::integer, ${firstWeek}::varchar, ${lastWeek}::varchar,
                     ${uniqueStart}::varchar)`,
            ),
            sql`, `,
          )}), "numbers" AS (
            SELECT c."i", c."first_week", u."subject_grade", u."week", u."count",
              CASE WHEN u."action" = 'unique-users' THEN 2 ELSE 0 END AS "priority"
            FROM "usage_counts" u
            JOIN "columns" c
              ON u."period_start" = c."start" AND u."week" BETWEEN ${started} AND c."last_week"
            WHERE u."period_kind"::text = ${period}
              AND u."action"::text IN ('unique-users', 'unique-users-so-far')
            UNION ALL
            SELECT c."i", c."first_week", s."subject_grade", c."last_week", COUNT(*), 1
            FROM "usage_seen" s
            JOIN "columns" c ON s."period_start" = c."start" AND s."first_week" <= c."last_week"
            WHERE c."i" = 0 AND s."period_kind" = ${period}::"enum_usage_seen_period_kind"
            GROUP BY c."i", c."first_week", s."subject_grade", c."last_week"
          )
          SELECT "i", "subject_grade", "week", "count", "newest" FROM (
            SELECT "i", "first_week", "subject_grade", "week", "count",
              ROW_NUMBER() OVER (
                PARTITION BY "i", "subject_grade", "week"
                ORDER BY "priority" DESC
              ) = 1 AS "weekly",
              ROW_NUMBER() OVER (
                PARTITION BY "i", "subject_grade"
                ORDER BY "week" DESC, "priority" DESC
              ) = 1 AS "newest"
            FROM "numbers"
          ) "snapshots"
          WHERE "weekly" AND ("newest" OR "week" >= "first_week")
        `)
      : []
    return {
      started,
      totals: rowsOf(totals).map((row) => ({
        column: Number(row.i),
        subjectGrade: gradeOf(row.subject_grade),
        action: String(row.action) as UsageAction,
        week: String(row.week),
        count: Number(row.count),
      })),
      lessons: rowsOf(lessons).map((row) => ({
        subjectGrade: Number(row.subject_grade),
        planKey: String(row.plan_key),
        lessonKey: row.lesson_key == null ? null : String(row.lesson_key),
        action: String(row.action) as UsageAction,
        count: Number(row.count),
      })),
      unique: rowsOf(unique).map((row) => ({
        column: Number(row.i),
        subjectGrade: gradeOf(row.subject_grade),
        week: String(row.week),
        count: Number(row.count),
        newest: row.newest === true,
      })),
    }
  })
}
