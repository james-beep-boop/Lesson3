import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "deck_versions_aids_sections_table_cells" ADD COLUMN "figure" varchar;
  ALTER TABLE "deck_versions_aids_sections_cards" ADD COLUMN "figure" varchar;
  ALTER TABLE "deck_versions_aids_sections" ADD COLUMN "figure" varchar;
  ALTER TABLE "deck_versions_aids_sections" ADD COLUMN "after_figure" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "aids_layout" varchar;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "deck_versions_aids_sections_table_cells" DROP COLUMN "figure";
  ALTER TABLE "deck_versions_aids_sections_cards" DROP COLUMN "figure";
  ALTER TABLE "deck_versions_aids_sections" DROP COLUMN "figure";
  ALTER TABLE "deck_versions_aids_sections" DROP COLUMN "after_figure";
  ALTER TABLE "deck_versions" DROP COLUMN "aids_layout";`)
}
