import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * Restores the safety net `20261128_050000_deck_edit_recovery` removed when it made
 * `source_version_id` and `lesson_plan_id` nullable (DECISIONS 2026-11-28). Constraint names and
 * expressions are `EDIT_RECOVERY_CHECKS` in `collections/EditRecovery.ts`, written out here so this
 * migration stays fixed if that code changes; a unit test checks the two agree.
 *
 * Rows that would violate the checks are repaired or removed first:
 *   1. No version at all: a version delete skipped the cascade hooks and `ON DELETE SET NULL` emptied
 *      the column. Nothing can address, show or restore such a row, and the kernel throws reading it
 *      back, so it is deleted, as the cascade hook would have done.
 *   2. A plan row whose `lesson_plan_id` went NULL: filled in again from its version, whose
 *      `lesson_plan_id` is NOT NULL.
 *   3. A deck row carrying a `lesson_plan_id`: never written by `start`, so the value is cleared.
 * A row with both version ids set cannot be written by `start` either. It is left alone, so the ADD
 * CONSTRAINT fails and the deploy stops, rather than guessing which version owns it.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DELETE FROM "edit_recovery"
      WHERE "source_version_id" IS NULL AND "deck_version_id" IS NULL;
    UPDATE "edit_recovery" AS er SET "lesson_plan_id" = v."lesson_plan_id"
      FROM "lesson_bundle_versions" AS v
      WHERE er."source_version_id" = v."id" AND er."lesson_plan_id" IS NULL;
    UPDATE "edit_recovery" SET "lesson_plan_id" = NULL
      WHERE "source_version_id" IS NULL AND "lesson_plan_id" IS NOT NULL;
    ALTER TABLE "edit_recovery" DROP CONSTRAINT IF EXISTS "edit_recovery_one_source_check";
    ALTER TABLE "edit_recovery" ADD CONSTRAINT "edit_recovery_one_source_check"
      CHECK (num_nonnulls(source_version_id, deck_version_id) = 1);
    ALTER TABLE "edit_recovery" DROP CONSTRAINT IF EXISTS "edit_recovery_lesson_plan_check";
    ALTER TABLE "edit_recovery" ADD CONSTRAINT "edit_recovery_lesson_plan_check"
      CHECK ((source_version_id IS NULL) = (lesson_plan_id IS NULL));
  `)
}

/** Drops the checks only; repaired or deleted rows stay as `up` left them. */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "edit_recovery" DROP CONSTRAINT IF EXISTS "edit_recovery_lesson_plan_check";
    ALTER TABLE "edit_recovery" DROP CONSTRAINT IF EXISTS "edit_recovery_one_source_check";
  `)
}
