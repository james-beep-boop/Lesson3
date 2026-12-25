import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/**
 * Issue 1194: notes for later (`collections/FeedbackNotes.ts`).
 *
 * The owner column is NOT NULL while its key is `ON DELETE set null`, as in favorites and messages:
 * `cascadeDeleteUserNotes` removes the rows before the account goes.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_feedback_notes_tags" AS ENUM('mistake', 'unclear', 'too-long', 'idea');
  CREATE TYPE "public"."enum_feedback_notes_source" AS ENUM('maandalio', 'classroom-manager');
  CREATE TABLE "feedback_notes_tags" (
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"value" "enum_feedback_notes_tags",
  	"id" serial PRIMARY KEY NOT NULL
  );
  
  CREATE TABLE "feedback_notes" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"owner_id" integer NOT NULL,
  	"client_note_id" varchar NOT NULL,
  	"ref_version_id" integer,
  	"ref_deck_version_id" integer,
  	"ref_plan_id" integer,
  	"ref_deck_id" integer,
  	"ref_lesson" numeric,
  	"ref_slide" numeric,
  	"ref_lesson_key" varchar,
  	"ref_label" varchar,
  	"text" varchar,
  	"written_at" timestamp(3) with time zone NOT NULL,
  	"source" "enum_feedback_notes_source" NOT NULL,
  	"posted_topic_id" integer,
  	"posted_at" timestamp(3) with time zone,
  	"original_version_label" varchar,
  	"original_slide" numeric,
  	"deleted_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "feedback_notes_tags" ADD CONSTRAINT "feedback_notes_tags_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."feedback_notes"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "feedback_notes" ADD CONSTRAINT "feedback_notes_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "feedback_notes" ADD CONSTRAINT "feedback_notes_ref_version_id_lesson_bundle_versions_id_fk" FOREIGN KEY ("ref_version_id") REFERENCES "public"."lesson_bundle_versions"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "feedback_notes" ADD CONSTRAINT "feedback_notes_ref_deck_version_id_deck_versions_id_fk" FOREIGN KEY ("ref_deck_version_id") REFERENCES "public"."deck_versions"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "feedback_notes" ADD CONSTRAINT "feedback_notes_ref_plan_id_lesson_plans_id_fk" FOREIGN KEY ("ref_plan_id") REFERENCES "public"."lesson_plans"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "feedback_notes" ADD CONSTRAINT "feedback_notes_ref_deck_id_decks_id_fk" FOREIGN KEY ("ref_deck_id") REFERENCES "public"."decks"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "feedback_notes" ADD CONSTRAINT "feedback_notes_posted_topic_id_discussion_topics_id_fk" FOREIGN KEY ("posted_topic_id") REFERENCES "public"."discussion_topics"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "feedback_notes_tags_order_idx" ON "feedback_notes_tags" USING btree ("order");
  CREATE INDEX "feedback_notes_tags_parent_idx" ON "feedback_notes_tags" USING btree ("parent_id");
  CREATE INDEX "feedback_notes_owner_idx" ON "feedback_notes" USING btree ("owner_id");
  CREATE INDEX "feedback_notes_ref_version_idx" ON "feedback_notes" USING btree ("ref_version_id");
  CREATE INDEX "feedback_notes_ref_deck_version_idx" ON "feedback_notes" USING btree ("ref_deck_version_id");
  CREATE INDEX "feedback_notes_ref_plan_idx" ON "feedback_notes" USING btree ("ref_plan_id");
  CREATE INDEX "feedback_notes_ref_deck_idx" ON "feedback_notes" USING btree ("ref_deck_id");
  CREATE INDEX "feedback_notes_ref_slide_idx" ON "feedback_notes" USING btree ("ref_slide");
  CREATE INDEX "feedback_notes_ref_lesson_key_idx" ON "feedback_notes" USING btree ("ref_lesson_key");
  CREATE INDEX "feedback_notes_posted_topic_idx" ON "feedback_notes" USING btree ("posted_topic_id");
  CREATE INDEX "feedback_notes_updated_at_idx" ON "feedback_notes" USING btree ("updated_at");
  CREATE INDEX "feedback_notes_created_at_idx" ON "feedback_notes" USING btree ("created_at");
  CREATE UNIQUE INDEX "owner_clientNoteId_idx" ON "feedback_notes" USING btree ("owner_id","client_note_id");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "feedback_notes_tags" CASCADE;
  DROP TABLE "feedback_notes" CASCADE;
  DROP TYPE "public"."enum_feedback_notes_tags";
  DROP TYPE "public"."enum_feedback_notes_source";`)
}
