import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "favorites" ALTER COLUMN "version_id" DROP NOT NULL;
  ALTER TABLE "favorites" ADD COLUMN "deck_version_id" integer;
  ALTER TABLE "favorites" ADD COLUMN "deck_id" integer;
  ALTER TABLE "favorites" ADD CONSTRAINT "favorites_deck_version_id_deck_versions_id_fk" FOREIGN KEY ("deck_version_id") REFERENCES "public"."deck_versions"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "favorites" ADD CONSTRAINT "favorites_deck_id_decks_id_fk" FOREIGN KEY ("deck_id") REFERENCES "public"."decks"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "favorites_deck_version_idx" ON "favorites" USING btree ("deck_version_id");
  CREATE INDEX "favorites_deck_idx" ON "favorites" USING btree ("deck_id");
  CREATE UNIQUE INDEX "user_deck_idx" ON "favorites" USING btree ("user_id","deck_id");
  ALTER TABLE "favorites" ADD CONSTRAINT "favorites_one_target" CHECK ((("version_id" IS NOT NULL AND "deck_version_id" IS NULL AND "deck_id" IS NULL)
      OR ("version_id" IS NULL AND "deck_version_id" IS NOT NULL AND "deck_id" IS NOT NULL)));`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  DELETE FROM "favorites" WHERE "deck_version_id" IS NOT NULL;
  ALTER TABLE "favorites"
    DROP CONSTRAINT "favorites_one_target",
    DROP COLUMN "deck_version_id",
    DROP COLUMN "deck_id",
    ALTER COLUMN "version_id" SET NOT NULL;`)
}
