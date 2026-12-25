import { type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
import type { SQLWrapper } from 'drizzle-orm'

/**
 * Issue 1249 (review of 1235): a forum post written before `usage_key` existed gets the key of the
 * usage count row it was added to, so that withdrawing it takes that count back. Without this, a
 * withdrawn post from before the upgrade stays in its plan's Usage total.
 *
 * A post's count row is the `forum-post` row of its week (Monday, Africa/Nairobi, as `usageWeek` writes
 * it) and of its plan, or of the school when its topic had no plan. A reply is counted on its topic's
 * plan, so it uses the topic's.
 *
 * - A plan's row is `plan:<id>`, or `ares:<unitId>` once the plan has an ARES ID. A plan can gain its ARES
 *   ID after its posts were counted (an ARES ingest binds it), so either key matches.
 * - A topic whose plan was deleted has its reference cleared, so it looks like a school topic. Its row is
 *   the deleted plan's, and that row cannot be found again. So a topic with no plan takes the school row
 *   only when no row of a plan that no longer exists is in its week.
 * - A post matches exactly one row or none. Two rows (a plan that gained its ARES ID in the same week)
 *   match none, and it keeps no key: the count stays, as it would for any post no row matches.
 *
 * That happens to a post written in the last millisecond of a week and counted in the next one.
 */

/**
 * The count row of one forum post: the `forum-post` row of its week and plan, as a scalar subquery.
 * `createdAt` and `planId` are SQL expressions for the post's own columns (a reply's plan is its topic's).
 */
function countRowOf(createdAt: string, planId: string): string {
  return `
    SELECT CASE WHEN count(*) = 1 THEN max(u."key") END
      FROM "usage_counts" AS u
      LEFT JOIN "lesson_plans" AS p ON p."id" = ${planId}
     WHERE u."action" = 'forum-post' AND u."lesson_key" IS NULL
       AND u."period_kind" IS NULL AND u."period_start" IS NULL
       AND u."week" = to_char(date_trunc('week', ${createdAt} AT TIME ZONE 'Africa/Nairobi'), 'YYYY-MM-DD')
       AND (
         u."plan_key" IN ('plan:' || p."id", 'ares:' || p."ares_unit_id")
         OR (
           p."id" IS NULL AND u."subject_grade" IS NULL AND u."plan_key" IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM "usage_counts" AS o
              WHERE o."action" = 'forum-post' AND o."lesson_key" IS NULL
                AND o."period_kind" IS NULL AND o."period_start" IS NULL
                AND o."week" = u."week" AND o."plan_key" IS NOT NULL
                AND NOT EXISTS (
                  SELECT 1 FROM "lesson_plans" AS live
                   WHERE o."plan_key" IN ('plan:' || live."id", 'ares:' || live."ares_unit_id"))
           )
         )
       )`
}

export async function stampLegacyForumPosts(db: {
  execute: (query: SQLWrapper | string) => Promise<unknown>
}): Promise<void> {
  await db.execute(sql`
    UPDATE "discussion_topics" AS t
       SET "usage_key" = (${sql.raw(countRowOf('t."created_at"', 't."ref_plan_id"'))})
     WHERE t."usage_key" IS NULL`)
  await db.execute(sql`
    UPDATE "discussion_replies" AS r
       SET "usage_key" = (${sql.raw(
         countRowOf(
           'r."created_at"',
           '(SELECT topic."ref_plan_id" FROM "discussion_topics" AS topic WHERE topic."id" = r."topic_id")',
         ),
       )})
     WHERE r."usage_key" IS NULL`)
}

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await stampLegacyForumPosts(db)
}

// Nothing to undo: the keys are only read by withdrawal, and an older release never reads them.
export async function down(): Promise<void> {}
