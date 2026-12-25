import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "deck_versions" ADD COLUMN "spec_unit_id" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "spec_lesson_id" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "aids_unit_id" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "aids_lesson_id" varchar;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "deck_versions" DROP COLUMN "spec_unit_id";
  ALTER TABLE "deck_versions" DROP COLUMN "spec_lesson_id";
  ALTER TABLE "deck_versions" DROP COLUMN "aids_unit_id";
  ALTER TABLE "deck_versions" DROP COLUMN "aids_lesson_id";`)
}
