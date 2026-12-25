import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "deck_versions_texts" (
      "id" serial PRIMARY KEY NOT NULL,
      "order" integer NOT NULL,
      "parent_id" integer NOT NULL,
      "path" varchar NOT NULL,
      "text" varchar,
      CONSTRAINT "deck_versions_texts_parent_fk" FOREIGN KEY ("parent_id")
        REFERENCES "public"."deck_versions"("id") ON DELETE cascade ON UPDATE no action
    );
    CREATE INDEX IF NOT EXISTS "deck_versions_texts_order_parent"
      ON "deck_versions_texts" USING btree ("order", "parent_id");

    ALTER TABLE "supporting_files" ADD COLUMN IF NOT EXISTS "uid" varchar;
    ALTER TABLE "supporting_files" ADD COLUMN IF NOT EXISTS "origin_installation" varchar;
    ALTER TABLE "supporting_files" ADD COLUMN IF NOT EXISTS "content_hash" varchar;
    ALTER TABLE "decks" ADD COLUMN IF NOT EXISTS "uid" varchar;
    ALTER TABLE "deck_versions" ADD COLUMN IF NOT EXISTS "uid" varchar;
    ALTER TABLE "deck_versions" ADD COLUMN IF NOT EXISTS "origin_installation" varchar;
    ALTER TABLE "deck_versions" ADD COLUMN IF NOT EXISTS "release_fingerprint" varchar;
    ALTER TABLE "deck_versions" ADD COLUMN IF NOT EXISTS "source_version_key" varchar;

    UPDATE "supporting_files" SET "uid" = gen_random_uuid()::text WHERE "uid" IS NULL;
    UPDATE "decks" SET "uid" = gen_random_uuid()::text WHERE "uid" IS NULL;
    UPDATE "deck_versions" SET "uid" = gen_random_uuid()::text WHERE "uid" IS NULL;
    UPDATE "supporting_files"
      SET "origin_installation" = (SELECT "installation_id" FROM "system_settings" ORDER BY "id" LIMIT 1)
      WHERE "origin_installation" IS NULL;
    UPDATE "deck_versions"
      SET "origin_installation" = (SELECT "installation_id" FROM "system_settings" ORDER BY "id" LIMIT 1)
      WHERE "origin_installation" IS NULL;

    -- Decks had no stored ancestry beyond source_version_id. Rebuild the surviving chain,
    -- up to MAX_LINEAGE (2000), with the oldest retained ancestor first. Historical imports
    -- have no original upload JSON to fingerprint, so they are named by their uid.
    WITH RECURSIVE ancestors AS (
      SELECT v."id" AS child_id, p."source_version_id",
        COALESCE(p."release_fingerprint", p."uid") AS key, 1 AS distance
      FROM "deck_versions" v
      JOIN "deck_versions" p ON p."id" = v."source_version_id"
      WHERE NOT EXISTS (
        SELECT 1 FROM "deck_versions_texts" t WHERE t."parent_id" = v."id" AND t."path" = 'lineageKeys'
      )
      UNION ALL
      SELECT a.child_id, p."source_version_id",
        COALESCE(p."release_fingerprint", p."uid"), a.distance + 1
      FROM ancestors a
      JOIN "deck_versions" p ON p."id" = a."source_version_id"
      WHERE a.distance < 2000
    )
    INSERT INTO "deck_versions_texts" ("order", "parent_id", "path", "text")
      SELECT row_number() OVER (PARTITION BY child_id ORDER BY distance DESC), child_id, 'lineageKeys', key
      FROM ancestors;

    UPDATE "deck_versions" v
      SET "source_version_key" = COALESCE(p."release_fingerprint", p."uid")
      FROM "deck_versions" p
      WHERE p."id" = v."source_version_id" AND v."source_version_key" IS NULL;

    ALTER TABLE "supporting_files" ALTER COLUMN "uid" SET NOT NULL;
    ALTER TABLE "supporting_files" ALTER COLUMN "origin_installation" SET NOT NULL;
    ALTER TABLE "decks" ALTER COLUMN "uid" SET NOT NULL;
    ALTER TABLE "deck_versions" ALTER COLUMN "uid" SET NOT NULL;
    ALTER TABLE "deck_versions" ALTER COLUMN "origin_installation" SET NOT NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS "supporting_files_uid_idx" ON "supporting_files" ("uid");
    CREATE INDEX IF NOT EXISTS "supporting_files_origin_installation_idx" ON "supporting_files" ("origin_installation");
    CREATE UNIQUE INDEX IF NOT EXISTS "decks_uid_idx" ON "decks" ("uid");
    CREATE UNIQUE INDEX IF NOT EXISTS "deck_versions_uid_idx" ON "deck_versions" ("uid");
    CREATE INDEX IF NOT EXISTS "deck_versions_origin_installation_idx" ON "deck_versions" ("origin_installation");
    CREATE INDEX IF NOT EXISTS "deck_versions_release_fingerprint_idx" ON "deck_versions" ("release_fingerprint");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE IF EXISTS "deck_versions_texts";
    ALTER TABLE "supporting_files" DROP COLUMN IF EXISTS "uid",
      DROP COLUMN IF EXISTS "origin_installation", DROP COLUMN IF EXISTS "content_hash";
    ALTER TABLE "decks" DROP COLUMN IF EXISTS "uid";
    ALTER TABLE "deck_versions" DROP COLUMN IF EXISTS "uid",
      DROP COLUMN IF EXISTS "origin_installation", DROP COLUMN IF EXISTS "release_fingerprint",
      DROP COLUMN IF EXISTS "source_version_key";
  `)
}
