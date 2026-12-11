import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Issue 712: P2's pilot presentation fields, stored natively like the rest of a deck spec. Each
// slide's check for understanding (`cfu_id`, `cfu`), the lesson's expected and held-back checks,
// the exit ticket, whether the spec listed `cfu_expected` at all (an empty list still turns quiz
// links off), a CFU slide's notes in their fixed order, and the aids' `no_aid_reason`. All are new
// and empty for stored decks, so nothing is backfilled.

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "deck_versions_spec_cfu_expected" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"value" varchar
  );
  
  CREATE TABLE "deck_versions_spec_cfu_held" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"value" varchar
  );
  
  CREATE TABLE "deck_versions_spec_slides_notes_ordered_items" (
  	"_order" integer NOT NULL,
  	"_parent_id" varchar NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"value" varchar
  );
  
  CREATE TABLE "deck_versions_spec_slides_notes_ordered" (
  	"_order" integer NOT NULL,
  	"_parent_id" varchar NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"label" varchar
  );
  
  CREATE TABLE "deck_versions_spec_slides_cfu_options" (
  	"_order" integer NOT NULL,
  	"_parent_id" varchar NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"value" varchar
  );
  
  ALTER TABLE "deck_versions_spec_slides" ADD COLUMN "cfu_id" varchar;
  ALTER TABLE "deck_versions_spec_slides" ADD COLUMN "cfu_figure_id" varchar;
  ALTER TABLE "deck_versions_spec_slides" ADD COLUMN "cfu_question" varchar;
  ALTER TABLE "deck_versions_spec_slides" ADD COLUMN "cfu_answer" varchar;
  ALTER TABLE "deck_versions_spec_slides" ADD COLUMN "cfu_module" varchar;
  ALTER TABLE "deck_versions_spec_slides" ADD COLUMN "cfu_lesson_id" varchar;
  ALTER TABLE "deck_versions_spec_slides" ADD COLUMN "cfu_part" numeric;
  ALTER TABLE "deck_versions_spec_slides" ADD COLUMN "cfu_returned_side" varchar;
  ALTER TABLE "deck_versions_spec_slides" ADD COLUMN "cfu_returned_title" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "spec_exit_ticket" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "spec_cfu_expected_listed" boolean;
  ALTER TABLE "deck_versions" ADD COLUMN "aids_no_aid_reason" varchar;
  ALTER TABLE "deck_versions_spec_cfu_expected" ADD CONSTRAINT "deck_versions_spec_cfu_expected_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "deck_versions_spec_cfu_held" ADD CONSTRAINT "deck_versions_spec_cfu_held_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "deck_versions_spec_slides_notes_ordered_items" ADD CONSTRAINT "deck_versions_spec_slides_notes_ordered_items_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions_spec_slides_notes_ordered"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "deck_versions_spec_slides_notes_ordered" ADD CONSTRAINT "deck_versions_spec_slides_notes_ordered_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions_spec_slides"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "deck_versions_spec_slides_cfu_options" ADD CONSTRAINT "deck_versions_spec_slides_cfu_options_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions_spec_slides"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "deck_versions_spec_cfu_expected_order_idx" ON "deck_versions_spec_cfu_expected" USING btree ("_order");
  CREATE INDEX "deck_versions_spec_cfu_expected_parent_id_idx" ON "deck_versions_spec_cfu_expected" USING btree ("_parent_id");
  CREATE INDEX "deck_versions_spec_cfu_held_order_idx" ON "deck_versions_spec_cfu_held" USING btree ("_order");
  CREATE INDEX "deck_versions_spec_cfu_held_parent_id_idx" ON "deck_versions_spec_cfu_held" USING btree ("_parent_id");
  CREATE INDEX "deck_versions_spec_slides_notes_ordered_items_order_idx" ON "deck_versions_spec_slides_notes_ordered_items" USING btree ("_order");
  CREATE INDEX "deck_versions_spec_slides_notes_ordered_items_parent_id_idx" ON "deck_versions_spec_slides_notes_ordered_items" USING btree ("_parent_id");
  CREATE INDEX "deck_versions_spec_slides_notes_ordered_order_idx" ON "deck_versions_spec_slides_notes_ordered" USING btree ("_order");
  CREATE INDEX "deck_versions_spec_slides_notes_ordered_parent_id_idx" ON "deck_versions_spec_slides_notes_ordered" USING btree ("_parent_id");
  CREATE INDEX "deck_versions_spec_slides_cfu_options_order_idx" ON "deck_versions_spec_slides_cfu_options" USING btree ("_order");
  CREATE INDEX "deck_versions_spec_slides_cfu_options_parent_id_idx" ON "deck_versions_spec_slides_cfu_options" USING btree ("_parent_id");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "deck_versions_spec_cfu_expected" CASCADE;
  DROP TABLE "deck_versions_spec_cfu_held" CASCADE;
  DROP TABLE "deck_versions_spec_slides_notes_ordered_items" CASCADE;
  DROP TABLE "deck_versions_spec_slides_notes_ordered" CASCADE;
  DROP TABLE "deck_versions_spec_slides_cfu_options" CASCADE;
  ALTER TABLE "deck_versions_spec_slides" DROP COLUMN "cfu_id";
  ALTER TABLE "deck_versions_spec_slides" DROP COLUMN "cfu_figure_id";
  ALTER TABLE "deck_versions_spec_slides" DROP COLUMN "cfu_question";
  ALTER TABLE "deck_versions_spec_slides" DROP COLUMN "cfu_answer";
  ALTER TABLE "deck_versions_spec_slides" DROP COLUMN "cfu_module";
  ALTER TABLE "deck_versions_spec_slides" DROP COLUMN "cfu_lesson_id";
  ALTER TABLE "deck_versions_spec_slides" DROP COLUMN "cfu_part";
  ALTER TABLE "deck_versions_spec_slides" DROP COLUMN "cfu_returned_side";
  ALTER TABLE "deck_versions_spec_slides" DROP COLUMN "cfu_returned_title";
  ALTER TABLE "deck_versions" DROP COLUMN "spec_exit_ticket";
  ALTER TABLE "deck_versions" DROP COLUMN "spec_cfu_expected_listed";
  ALTER TABLE "deck_versions" DROP COLUMN "aids_no_aid_reason";`)
}
