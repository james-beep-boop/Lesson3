import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/** Issue 1193: when a Site Administrator marked a discussion topic as dealt with, and who did. */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "discussion_topics" ADD COLUMN "handled_at" timestamp(3) with time zone;
  ALTER TABLE "discussion_topics" ADD COLUMN "handled_by_id" integer;
  ALTER TABLE "discussion_topics" ADD CONSTRAINT "discussion_topics_handled_by_id_users_id_fk" FOREIGN KEY ("handled_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "discussion_topics_handled_by_idx" ON "discussion_topics" USING btree ("handled_by_id");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "discussion_topics" DROP COLUMN "handled_at";
  ALTER TABLE "discussion_topics" DROP COLUMN "handled_by_id";`)
}
