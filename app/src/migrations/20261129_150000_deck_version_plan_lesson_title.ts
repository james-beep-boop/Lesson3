import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * Adds `deck_versions.plan_lesson_title` (issue 535): the title of the plan lesson a deck version was
 * made for. It is filled on create by `recordPlanLessonTitle` (src/decks/planLessonTitle.ts). Existing
 * rows stay null, and the lesson page shows nothing for them.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`ALTER TABLE "deck_versions" ADD COLUMN "plan_lesson_title" varchar;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`ALTER TABLE "deck_versions" DROP COLUMN "plan_lesson_title";`)
}
