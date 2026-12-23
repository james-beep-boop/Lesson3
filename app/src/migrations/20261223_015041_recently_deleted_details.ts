import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// What Manage → Recently deleted shows for each held item (issue 1143), copied out of its snapshot so
// the list never unpacks one. `official_history` starts with every version known to have been Official:
// the present ones, the plan versions they replaced, and each 1.0.0. Only an upload makes a 1.0.0, and
// it always makes it Official. Other earlier changes of Official were not recorded.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "recently_deleted" ADD COLUMN "versions" integer;
    ALTER TABLE "recently_deleted" ADD COLUMN "was_official" boolean DEFAULT false NOT NULL;
    ALTER TABLE "recently_deleted" ADD COLUMN "document_kind" text;
    ALTER TABLE "recently_deleted" ADD COLUMN "ares_unit_id" text;
    CREATE TABLE "official_history" ("version" text PRIMARY KEY NOT NULL);
    INSERT INTO "official_history" ("version")
      SELECT 'lesson-bundle-versions:' || id FROM "lesson_bundle_versions" WHERE semver = '1.0.0'
      UNION SELECT 'deck-versions:' || id FROM "deck_versions" WHERE semver = '1.0.0'
      UNION SELECT 'lesson-bundle-versions:' || official_version_id FROM "lesson_plans"
        WHERE official_version_id IS NOT NULL
      UNION SELECT 'lesson-bundle-versions:' || official_changed_from_id FROM "lesson_plans"
        WHERE official_changed_from_id IS NOT NULL
      UNION SELECT 'deck-versions:' || official_version_id FROM "decks"
        WHERE official_version_id IS NOT NULL
      UNION SELECT kind || ':' || (snapshot -> kind -> 0 ->> 'id') FROM "recently_deleted"
        WHERE kind IN ('lesson-bundle-versions', 'deck-versions')
          AND (semver = '1.0.0' OR (snapshot -> 'previousOfficial') IS NOT NULL);
    UPDATE "recently_deleted" SET
      "versions" = CASE kind
        WHEN 'lesson-plans' THEN jsonb_array_length(coalesce(snapshot -> 'lesson-bundle-versions', '[]'))
        WHEN 'decks' THEN jsonb_array_length(coalesce(snapshot -> 'deck-versions', '[]'))
      END,
      "was_official" = EXISTS (SELECT 1 FROM "official_history"
        WHERE version = kind || ':' || (snapshot -> kind -> 0 ->> 'id')),
      "document_kind" = CASE kind WHEN 'supporting-files' THEN snapshot -> kind -> 0 ->> 'kind' END,
      "ares_unit_id" = CASE kind WHEN 'lesson-plans' THEN snapshot -> kind -> 0 ->> 'aresUnitId' END;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE "official_history";
    ALTER TABLE "recently_deleted" DROP COLUMN "versions";
    ALTER TABLE "recently_deleted" DROP COLUMN "was_official";
    ALTER TABLE "recently_deleted" DROP COLUMN "document_kind";
    ALTER TABLE "recently_deleted" DROP COLUMN "ares_unit_id";
  `)
}
