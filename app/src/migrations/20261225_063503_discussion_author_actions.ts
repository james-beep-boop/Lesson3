import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/** Issue 1235: when an author edited their own forum post, when they withdrew it, and the usage count
 *  row it was added to. */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "discussion_topics" ADD COLUMN "edited_at" timestamp(3) with time zone;
  ALTER TABLE "discussion_topics" ADD COLUMN "withdrawn_at" timestamp(3) with time zone;
  ALTER TABLE "discussion_topics" ADD COLUMN "usage_key" varchar;
  ALTER TABLE "discussion_replies" ADD COLUMN "edited_at" timestamp(3) with time zone;
  ALTER TABLE "discussion_replies" ADD COLUMN "withdrawn_at" timestamp(3) with time zone;
  ALTER TABLE "discussion_replies" ADD COLUMN "usage_key" varchar;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "discussion_topics" DROP COLUMN "edited_at";
  ALTER TABLE "discussion_topics" DROP COLUMN "withdrawn_at";
  ALTER TABLE "discussion_topics" DROP COLUMN "usage_key";
  ALTER TABLE "discussion_replies" DROP COLUMN "edited_at";
  ALTER TABLE "discussion_replies" DROP COLUMN "withdrawn_at";
  ALTER TABLE "discussion_replies" DROP COLUMN "usage_key";`)
}
