import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/**
 * Issue 654: a message, a discussion topic and a reply may reference a presentation (deck) version
 * instead of a lesson plan version. One nullable column each, like the lesson references beside them:
 * deleting the presentation version clears the reference (`SET NULL`) and the stored label stays.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "messages" ADD COLUMN "deck_version_id" integer;
  ALTER TABLE "discussion_topics" ADD COLUMN "ref_deck_version_id" integer;
  ALTER TABLE "discussion_replies" ADD COLUMN "ref_deck_version_id" integer;
  ALTER TABLE "messages" ADD CONSTRAINT "messages_deck_version_id_deck_versions_id_fk" FOREIGN KEY ("deck_version_id") REFERENCES "public"."deck_versions"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "discussion_topics" ADD CONSTRAINT "discussion_topics_ref_deck_version_id_deck_versions_id_fk" FOREIGN KEY ("ref_deck_version_id") REFERENCES "public"."deck_versions"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "discussion_replies" ADD CONSTRAINT "discussion_replies_ref_deck_version_id_deck_versions_id_fk" FOREIGN KEY ("ref_deck_version_id") REFERENCES "public"."deck_versions"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "messages_deck_version_idx" ON "messages" USING btree ("deck_version_id");
  CREATE INDEX "discussion_topics_ref_deck_version_idx" ON "discussion_topics" USING btree ("ref_deck_version_id");
  CREATE INDEX "discussion_replies_ref_deck_version_idx" ON "discussion_replies" USING btree ("ref_deck_version_id");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "messages" DROP COLUMN "deck_version_id";
  ALTER TABLE "discussion_topics" DROP COLUMN "ref_deck_version_id";
  ALTER TABLE "discussion_replies" DROP COLUMN "ref_deck_version_id";`)
}
