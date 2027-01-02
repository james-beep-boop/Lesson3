import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "discussion_topics" ADD COLUMN "original_version_label" varchar;
  ALTER TABLE "discussion_topics" ADD COLUMN "original_slide" numeric;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "discussion_topics" DROP COLUMN "original_version_label";
  ALTER TABLE "discussion_topics" DROP COLUMN "original_slide";`)
}
