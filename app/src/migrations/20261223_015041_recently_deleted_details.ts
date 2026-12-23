import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// What Manage → Recently deleted shows for each held item (issue 1143), copied out of its snapshot so
// the list never unpacks one.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "recently_deleted" ADD COLUMN "versions" integer;
    ALTER TABLE "recently_deleted" ADD COLUMN "was_official" boolean DEFAULT false NOT NULL;
    ALTER TABLE "recently_deleted" ADD COLUMN "document_kind" text;
    ALTER TABLE "recently_deleted" ADD COLUMN "ares_unit_id" text;
    UPDATE "recently_deleted" SET
      "versions" = CASE kind
        WHEN 'lesson-plans' THEN jsonb_array_length(coalesce(snapshot -> 'lesson-bundle-versions', '[]'))
        WHEN 'decks' THEN jsonb_array_length(coalesce(snapshot -> 'deck-versions', '[]'))
      END,
      "was_official" = (snapshot -> 'previousOfficial') IS NOT NULL,
      "document_kind" = CASE kind WHEN 'supporting-files' THEN snapshot -> kind -> 0 ->> 'kind' END,
      "ares_unit_id" = CASE kind WHEN 'lesson-plans' THEN snapshot -> kind -> 0 ->> 'aresUnitId' END;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "recently_deleted" DROP COLUMN "versions";
    ALTER TABLE "recently_deleted" DROP COLUMN "was_official";
    ALTER TABLE "recently_deleted" DROP COLUMN "document_kind";
    ALTER TABLE "recently_deleted" DROP COLUMN "ares_unit_id";
  `)
}
