import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/**
 * Issue 1215: the permanent ARES document ID of a Quick Check, answer key or materials file. Files
 * already stored keep an empty ID: nothing is guessed, and empty IDs never clash.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "supporting_files" ADD COLUMN "document_id" varchar;
  CREATE UNIQUE INDEX "documentId_mimeType_idx" ON "supporting_files" USING btree ("document_id","mime_type");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  DROP INDEX "documentId_mimeType_idx";
  ALTER TABLE "supporting_files" DROP COLUMN "document_id";`)
}
