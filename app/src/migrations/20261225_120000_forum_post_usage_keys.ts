import { type MigrateUpArgs, sql } from '@payloadcms/db-postgres'
import type { SQLWrapper } from 'drizzle-orm'

/**
 * Issue 1249 (review of 1235): a forum post written before `usage_key` existed gets the key of the
 * usage count row it was added to, so that withdrawing it takes that count back. Without this, a
 * withdrawn post from before the upgrade stays in its plan's Usage total.
 *
 * A post's count row is the `forum-post` row of its week (Monday, Africa/Nairobi, as `usageWeek` writes
 * it), for its topic's plan (`planKeyOf`, and the plan's subject-grade), or for the school when the
 * topic has no plan. This finds that row from the same columns the count was written with, so it
 * matches exactly one row or none. A reply is counted on its topic's plan, so it uses the topic's.
 *
 * Posts that match no row keep no key, as before. That happens to a post written in the last
 * millisecond of a week and counted in the next one. A post whose plan was deleted (its reference is
 * cleared) matches the school row of its week, when there is one: its plan's row cannot be found again.
 */
export async function stampLegacyForumPosts(db: {
  execute: (query: SQLWrapper | string) => Promise<unknown>
}): Promise<void> {
  // The key `planKeyOf` gives the plan, or NULL for the school.
  await db.execute(sql`
    UPDATE "discussion_topics" AS t
       SET "usage_key" = (
         SELECT u."key"
           FROM "usage_counts" AS u
           LEFT JOIN "lesson_plans" AS p ON p."id" = t."ref_plan_id"
          WHERE u."action" = 'forum-post' AND u."lesson_key" IS NULL
            AND u."period_kind" IS NULL AND u."period_start" IS NULL
            AND u."week" = to_char(date_trunc('week', t."created_at" AT TIME ZONE 'Africa/Nairobi'), 'YYYY-MM-DD')
            AND u."subject_grade" IS NOT DISTINCT FROM p."subject_grade_id"
            AND u."plan_key" IS NOT DISTINCT FROM (
              CASE WHEN p."id" IS NULL THEN NULL
                   WHEN COALESCE(p."ares_unit_id", '') <> '' THEN 'ares:' || p."ares_unit_id"
                   ELSE 'plan:' || p."id" END))
     WHERE t."usage_key" IS NULL`)
  await db.execute(sql`
    UPDATE "discussion_replies" AS r
       SET "usage_key" = (
         SELECT u."key"
           FROM "usage_counts" AS u
           JOIN "discussion_topics" AS topic ON topic."id" = r."topic_id"
           LEFT JOIN "lesson_plans" AS p ON p."id" = topic."ref_plan_id"
          WHERE u."action" = 'forum-post' AND u."lesson_key" IS NULL
            AND u."period_kind" IS NULL AND u."period_start" IS NULL
            AND u."week" = to_char(date_trunc('week', r."created_at" AT TIME ZONE 'Africa/Nairobi'), 'YYYY-MM-DD')
            AND u."subject_grade" IS NOT DISTINCT FROM p."subject_grade_id"
            AND u."plan_key" IS NOT DISTINCT FROM (
              CASE WHEN p."id" IS NULL THEN NULL
                   WHEN COALESCE(p."ares_unit_id", '') <> '' THEN 'ares:' || p."ares_unit_id"
                   ELSE 'plan:' || p."id" END))
     WHERE r."usage_key" IS NULL`)
}

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await stampLegacyForumPosts(db)
}

// Nothing to undo: the keys are only read by withdrawal, and an older release never reads them.
export async function down(): Promise<void> {}
