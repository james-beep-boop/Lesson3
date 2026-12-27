import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "lesson_bundle_versions" ADD COLUMN "curation_approved_at" timestamp(3) with time zone;
  ALTER TABLE "lesson_bundle_versions" ADD COLUMN "curation_approved_by_id" integer;
  ALTER TABLE "lesson_bundle_versions" ADD COLUMN "curation_decision" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "curation_approved_at" timestamp(3) with time zone;
  ALTER TABLE "deck_versions" ADD COLUMN "curation_approved_by_id" integer;
  ALTER TABLE "deck_versions" ADD COLUMN "curation_decision" varchar;
  ALTER TABLE "lesson_bundle_versions" ADD CONSTRAINT "lesson_bundle_versions_curation_approved_by_id_users_id_fk" FOREIGN KEY ("curation_approved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "deck_versions" ADD CONSTRAINT "deck_versions_curation_approved_by_id_users_id_fk" FOREIGN KEY ("curation_approved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "lesson_bundle_versions_curation_approved_by_idx" ON "lesson_bundle_versions" USING btree ("curation_approved_by_id");
  CREATE INDEX "deck_versions_curation_approved_by_idx" ON "deck_versions" USING btree ("curation_approved_by_id");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "lesson_bundle_versions" DROP CONSTRAINT "lesson_bundle_versions_curation_approved_by_id_users_id_fk";
  ALTER TABLE "deck_versions" DROP CONSTRAINT "deck_versions_curation_approved_by_id_users_id_fk";
  DROP INDEX "lesson_bundle_versions_curation_approved_by_idx";
  DROP INDEX "deck_versions_curation_approved_by_idx";
  ALTER TABLE "lesson_bundle_versions" DROP COLUMN "curation_approved_at";
  ALTER TABLE "lesson_bundle_versions" DROP COLUMN "curation_approved_by_id";
  ALTER TABLE "lesson_bundle_versions" DROP COLUMN "curation_decision";
  ALTER TABLE "deck_versions" DROP COLUMN "curation_approved_at";
  ALTER TABLE "deck_versions" DROP COLUMN "curation_approved_by_id";
  ALTER TABLE "deck_versions" DROP COLUMN "curation_decision";`)
}
