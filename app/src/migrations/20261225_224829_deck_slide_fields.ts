import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Issue 1277: three optional presentation fields that come only from ARES: `hero.omit_art`, a slide's
// `materials_cue` and a block's `vectors` (`vectors_listed`: ARES sent the list, even empty). All are
// new and empty for stored presentations, so nothing is backfilled.

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "deck_versions_spec_slides_blocks_vectors_rows" (
  	"_order" integer NOT NULL,
  	"_parent_id" varchar NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"value" varchar
  );
  
  CREATE TABLE "deck_versions_spec_slides_blocks_vectors" (
  	"_order" integer NOT NULL,
  	"_parent_id" varchar NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"name" varchar
  );
  
  ALTER TABLE "deck_versions_spec_slides" ADD COLUMN "materials_cue" varchar;
  ALTER TABLE "deck_versions_spec_slides_blocks" ADD COLUMN "vectors_listed" boolean;
  ALTER TABLE "deck_versions" ADD COLUMN "spec_hero_omit_art" boolean;
  ALTER TABLE "deck_versions_spec_slides_blocks_vectors_rows" ADD CONSTRAINT "deck_versions_spec_slides_blocks_vectors_rows_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions_spec_slides_blocks_vectors"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "deck_versions_spec_slides_blocks_vectors" ADD CONSTRAINT "deck_versions_spec_slides_blocks_vectors_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions_spec_slides_blocks"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "deck_versions_spec_slides_blocks_vectors_rows_order_idx" ON "deck_versions_spec_slides_blocks_vectors_rows" USING btree ("_order");
  CREATE INDEX "deck_versions_spec_slides_blocks_vectors_rows_parent_id_idx" ON "deck_versions_spec_slides_blocks_vectors_rows" USING btree ("_parent_id");
  CREATE INDEX "deck_versions_spec_slides_blocks_vectors_order_idx" ON "deck_versions_spec_slides_blocks_vectors" USING btree ("_order");
  CREATE INDEX "deck_versions_spec_slides_blocks_vectors_parent_id_idx" ON "deck_versions_spec_slides_blocks_vectors" USING btree ("_parent_id");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "deck_versions_spec_slides_blocks_vectors_rows" CASCADE;
  DROP TABLE "deck_versions_spec_slides_blocks_vectors" CASCADE;
  ALTER TABLE "deck_versions_spec_slides" DROP COLUMN "materials_cue";
  ALTER TABLE "deck_versions_spec_slides_blocks" DROP COLUMN "vectors_listed";
  ALTER TABLE "deck_versions" DROP COLUMN "spec_hero_omit_art";`)
}
