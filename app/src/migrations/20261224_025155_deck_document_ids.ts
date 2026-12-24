import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/** Issue 1201: the permanent ARES document IDs of presentations and their handouts. */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "decks" ADD COLUMN "documents_presentation" varchar;
  ALTER TABLE "decks" ADD COLUMN "documents_teacher_notes" varchar;
  ALTER TABLE "decks" ADD COLUMN "documents_reference_figures" varchar;
  ALTER TABLE "deck_versions_aids" ADD COLUMN "document_id" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "spec_documents_presentation" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "spec_documents_teacher_notes" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "spec_documents_reference_figures" varchar;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "decks" DROP COLUMN "documents_presentation";
  ALTER TABLE "decks" DROP COLUMN "documents_teacher_notes";
  ALTER TABLE "decks" DROP COLUMN "documents_reference_figures";
  ALTER TABLE "deck_versions_aids" DROP COLUMN "document_id";
  ALTER TABLE "deck_versions" DROP COLUMN "spec_documents_presentation";
  ALTER TABLE "deck_versions" DROP COLUMN "spec_documents_teacher_notes";
  ALTER TABLE "deck_versions" DROP COLUMN "spec_documents_reference_figures";`)
}
