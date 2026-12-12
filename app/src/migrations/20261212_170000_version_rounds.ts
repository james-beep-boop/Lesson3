import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * Rounds and replaced versions (issue 770; `fields/versionRound.ts`).
 *
 * Every existing plan, presentation and version is in round 1 and nothing is replaced. Version
 * numbers become unique per (parent, round, semver), so a replaced plan can start again at 1.0.0.
 *
 * ⚑ `round` is NOT NULL DEFAULT 1 here although the Payload field is not `required` (the same split
 * as `uid`; the snapshot records the field as Payload generates it). The default is what gives every
 * existing row round 1, and it stays: Recently deleted restores a held row with the adapter's own
 * insert, and a row held before this migration has no `round` to insert.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "lesson_plans" ADD COLUMN "round" numeric DEFAULT 1 NOT NULL;
  ALTER TABLE "lesson_bundle_versions" ADD COLUMN "round" numeric DEFAULT 1 NOT NULL;
  ALTER TABLE "lesson_bundle_versions" ADD COLUMN "replaced_at" timestamp(3) with time zone;
  ALTER TABLE "decks" ADD COLUMN "round" numeric DEFAULT 1 NOT NULL;
  ALTER TABLE "deck_versions" ADD COLUMN "round" numeric DEFAULT 1 NOT NULL;
  ALTER TABLE "deck_versions" ADD COLUMN "replaced_at" timestamp(3) with time zone;
  DROP INDEX "lessonPlan_semver_idx";
  DROP INDEX "deck_semver_idx";
  CREATE INDEX "lesson_bundle_versions_replaced_at_idx" ON "lesson_bundle_versions" USING btree ("replaced_at");
  CREATE UNIQUE INDEX "lessonPlan_round_semver_idx" ON "lesson_bundle_versions" USING btree ("lesson_plan_id","round","semver");
  CREATE INDEX "deck_versions_replaced_at_idx" ON "deck_versions" USING btree ("replaced_at");
  CREATE UNIQUE INDEX "deck_round_semver_idx" ON "deck_versions" USING btree ("deck_id","round","semver");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // After a replace, two versions of one parent can share a number in different rounds, and the
  // old (parent, semver) index cannot hold them. Refuse rather than delete anyone's version.
  // ⚑ Recently deleted counts too (review of #795, R10): a held plan, presentation or version from
  // after a replace would come back under the old index and could not be restored, so any held row
  // past round 1, or any held replaced version, refuses the undo as a live one does.
  await db.execute(sql`
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM "lesson_plans" WHERE "round" > 1)
      OR EXISTS (SELECT 1 FROM "decks" WHERE "round" > 1)
      OR EXISTS (
        SELECT 1 FROM "recently_deleted" held,
          LATERAL jsonb_array_elements(
            COALESCE(held."snapshot" -> 'lesson-plans', '[]'::jsonb)
              || COALESCE(held."snapshot" -> 'lesson-bundle-versions', '[]'::jsonb)
              || COALESCE(held."snapshot" -> 'decks', '[]'::jsonb)
              || COALESCE(held."snapshot" -> 'deck-versions', '[]'::jsonb)) AS doc
        WHERE COALESCE((doc ->> 'round')::numeric, 1) > 1 OR doc ->> 'replacedAt' IS NOT NULL) THEN
      RAISE EXCEPTION 'Cannot undo version rounds: a lesson plan or presentation has been replaced (Recently deleted included). Restore a backup taken before the replace instead.';
    END IF;
  END $$;
  DROP INDEX "lesson_bundle_versions_replaced_at_idx";
  DROP INDEX "lessonPlan_round_semver_idx";
  DROP INDEX "deck_versions_replaced_at_idx";
  DROP INDEX "deck_round_semver_idx";
  CREATE UNIQUE INDEX "lessonPlan_semver_idx" ON "lesson_bundle_versions" USING btree ("lesson_plan_id","semver");
  CREATE UNIQUE INDEX "deck_semver_idx" ON "deck_versions" USING btree ("deck_id","semver");
  ALTER TABLE "lesson_plans" DROP COLUMN "round";
  ALTER TABLE "lesson_bundle_versions" DROP COLUMN "round";
  ALTER TABLE "lesson_bundle_versions" DROP COLUMN "replaced_at";
  ALTER TABLE "decks" DROP COLUMN "round";
  ALTER TABLE "deck_versions" DROP COLUMN "round";
  ALTER TABLE "deck_versions" DROP COLUMN "replaced_at";`)
}
