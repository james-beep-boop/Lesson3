import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "deck_versions_spec_glance_big_ideas" (
      "_order" integer NOT NULL,
      "_parent_id" integer NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "value" varchar
    );
    ALTER TABLE "deck_versions_spec_slides" ADD COLUMN "cfu_about" varchar;
    ALTER TABLE "deck_versions_spec_glance_big_ideas" ADD CONSTRAINT "deck_versions_spec_glance_big_ideas_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "deck_versions_spec_glance_big_ideas_order_idx" ON "deck_versions_spec_glance_big_ideas" USING btree ("_order");
    CREATE INDEX "deck_versions_spec_glance_big_ideas_parent_id_idx" ON "deck_versions_spec_glance_big_ideas" USING btree ("_parent_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE "deck_versions_spec_glance_big_ideas";
    ALTER TABLE "deck_versions_spec_slides" DROP COLUMN "cfu_about";
  `)
}
