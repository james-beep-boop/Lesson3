import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/**
 * Issue 1192: a discussion topic or reply may name a lesson, a slide of its presentation version, and
 * up to three tags, and keeps the presentation it is about. New nullable columns, their indexes and one
 * tag table each. Posts written before this get their presentation, and keep the rest empty.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  CREATE TYPE "public"."enum_discussion_topics_tags" AS ENUM('mistake', 'unclear', 'too-long', 'idea');
  CREATE TYPE "public"."enum_discussion_replies_tags" AS ENUM('mistake', 'unclear', 'too-long', 'idea');
  CREATE TABLE "discussion_topics_tags" (
    "order" integer NOT NULL,
    "parent_id" integer NOT NULL,
    "value" "enum_discussion_topics_tags",
    "id" serial PRIMARY KEY NOT NULL
  );

  CREATE TABLE "discussion_replies_tags" (
    "order" integer NOT NULL,
    "parent_id" integer NOT NULL,
    "value" "enum_discussion_replies_tags",
    "id" serial PRIMARY KEY NOT NULL
  );

  ALTER TABLE "discussion_topics" ADD COLUMN "ref_deck_id" integer;
  ALTER TABLE "discussion_replies" ADD COLUMN "ref_deck_id" integer;
  ALTER TABLE "discussion_topics" ADD COLUMN "ref_lesson" numeric;
  ALTER TABLE "discussion_topics" ADD COLUMN "ref_slide" numeric;
  ALTER TABLE "discussion_topics" ADD COLUMN "ref_lesson_key" varchar;
  ALTER TABLE "discussion_replies" ADD COLUMN "ref_lesson" numeric;
  ALTER TABLE "discussion_replies" ADD COLUMN "ref_slide" numeric;
  ALTER TABLE "discussion_replies" ADD COLUMN "ref_lesson_key" varchar;
  ALTER TABLE "discussion_topics_tags" ADD CONSTRAINT "discussion_topics_tags_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."discussion_topics"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "discussion_replies_tags" ADD CONSTRAINT "discussion_replies_tags_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."discussion_replies"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "discussion_topics" ADD CONSTRAINT "discussion_topics_ref_deck_id_decks_id_fk" FOREIGN KEY ("ref_deck_id") REFERENCES "public"."decks"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "discussion_replies" ADD CONSTRAINT "discussion_replies_ref_deck_id_decks_id_fk" FOREIGN KEY ("ref_deck_id") REFERENCES "public"."decks"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "discussion_topics_ref_deck_idx" ON "discussion_topics" USING btree ("ref_deck_id");
  CREATE INDEX "discussion_replies_ref_deck_idx" ON "discussion_replies" USING btree ("ref_deck_id");
  CREATE INDEX "discussion_topics_tags_order_idx" ON "discussion_topics_tags" USING btree ("order");
  CREATE INDEX "discussion_topics_tags_parent_idx" ON "discussion_topics_tags" USING btree ("parent_id");
  CREATE INDEX "discussion_replies_tags_order_idx" ON "discussion_replies_tags" USING btree ("order");
  CREATE INDEX "discussion_replies_tags_parent_idx" ON "discussion_replies_tags" USING btree ("parent_id");
  CREATE INDEX "discussion_topics_ref_slide_idx" ON "discussion_topics" USING btree ("ref_slide");
  CREATE INDEX "discussion_topics_ref_lesson_key_idx" ON "discussion_topics" USING btree ("ref_lesson_key");
  CREATE INDEX "discussion_replies_ref_slide_idx" ON "discussion_replies" USING btree ("ref_slide");
  CREATE INDEX "discussion_replies_ref_lesson_key_idx" ON "discussion_replies" USING btree ("ref_lesson_key");

  UPDATE "discussion_topics" p SET "ref_deck_id" = v."deck_id"
    FROM "deck_versions" v WHERE v."id" = p."ref_deck_version_id";
  UPDATE "discussion_replies" p SET "ref_deck_id" = v."deck_id"
    FROM "deck_versions" v WHERE v."id" = p."ref_deck_version_id";`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  DROP TABLE "discussion_topics_tags" CASCADE;
  DROP TABLE "discussion_replies_tags" CASCADE;
  DROP INDEX "discussion_topics_ref_slide_idx";
  DROP INDEX "discussion_topics_ref_lesson_key_idx";
  DROP INDEX "discussion_replies_ref_slide_idx";
  DROP INDEX "discussion_replies_ref_lesson_key_idx";
  ALTER TABLE "discussion_topics" DROP COLUMN "ref_deck_id";
  ALTER TABLE "discussion_replies" DROP COLUMN "ref_deck_id";
  ALTER TABLE "discussion_topics" DROP COLUMN "ref_lesson";
  ALTER TABLE "discussion_topics" DROP COLUMN "ref_slide";
  ALTER TABLE "discussion_topics" DROP COLUMN "ref_lesson_key";
  ALTER TABLE "discussion_replies" DROP COLUMN "ref_lesson";
  ALTER TABLE "discussion_replies" DROP COLUMN "ref_slide";
  ALTER TABLE "discussion_replies" DROP COLUMN "ref_lesson_key";
  DROP TYPE "public"."enum_discussion_topics_tags";
  DROP TYPE "public"."enum_discussion_replies_tags";`)
}
