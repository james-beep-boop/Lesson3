import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "deck_versions_aids_sections_table_cells" (
      "_order" integer NOT NULL,
      "_parent_id" varchar NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "value" varchar
    );
    CREATE TABLE "deck_versions_aids_sections_table" (
      "_order" integer NOT NULL,
      "_parent_id" varchar NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL
    );
    CREATE TABLE "deck_versions_aids_sections_cards" (
      "_order" integer NOT NULL,
      "_parent_id" varchar NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "value" varchar
    );
    CREATE TABLE "deck_versions_aids_sections" (
      "_order" integer NOT NULL,
      "_parent_id" varchar NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "heading" varchar,
      "text" varchar,
      "lines" numeric
    );
    CREATE TABLE "deck_versions_aids_answers" (
      "_order" integer NOT NULL,
      "_parent_id" varchar NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "value" varchar
    );
    CREATE TABLE "deck_versions_aids" (
      "_order" integer NOT NULL,
      "_parent_id" integer NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "kind" varchar,
      "title" varchar,
      "slide" varchar,
      "intro" varchar
    );
    ALTER TABLE "deck_versions_aids_sections_table_cells" ADD CONSTRAINT "deck_versions_aids_sections_table_cells_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions_aids_sections_table"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "deck_versions_aids_sections_table" ADD CONSTRAINT "deck_versions_aids_sections_table_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions_aids_sections"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "deck_versions_aids_sections_cards" ADD CONSTRAINT "deck_versions_aids_sections_cards_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions_aids_sections"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "deck_versions_aids_sections" ADD CONSTRAINT "deck_versions_aids_sections_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions_aids"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "deck_versions_aids_answers" ADD CONSTRAINT "deck_versions_aids_answers_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions_aids"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "deck_versions_aids" ADD CONSTRAINT "deck_versions_aids_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."deck_versions"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "deck_versions_aids_sections_table_cells_order_idx" ON "deck_versions_aids_sections_table_cells" USING btree ("_order");
    CREATE INDEX "deck_versions_aids_sections_table_cells_parent_id_idx" ON "deck_versions_aids_sections_table_cells" USING btree ("_parent_id");
    CREATE INDEX "deck_versions_aids_sections_table_order_idx" ON "deck_versions_aids_sections_table" USING btree ("_order");
    CREATE INDEX "deck_versions_aids_sections_table_parent_id_idx" ON "deck_versions_aids_sections_table" USING btree ("_parent_id");
    CREATE INDEX "deck_versions_aids_sections_cards_order_idx" ON "deck_versions_aids_sections_cards" USING btree ("_order");
    CREATE INDEX "deck_versions_aids_sections_cards_parent_id_idx" ON "deck_versions_aids_sections_cards" USING btree ("_parent_id");
    CREATE INDEX "deck_versions_aids_sections_order_idx" ON "deck_versions_aids_sections" USING btree ("_order");
    CREATE INDEX "deck_versions_aids_sections_parent_id_idx" ON "deck_versions_aids_sections" USING btree ("_parent_id");
    CREATE INDEX "deck_versions_aids_answers_order_idx" ON "deck_versions_aids_answers" USING btree ("_order");
    CREATE INDEX "deck_versions_aids_answers_parent_id_idx" ON "deck_versions_aids_answers" USING btree ("_parent_id");
    CREATE INDEX "deck_versions_aids_order_idx" ON "deck_versions_aids" USING btree ("_order");
    CREATE INDEX "deck_versions_aids_parent_id_idx" ON "deck_versions_aids" USING btree ("_parent_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE
      "deck_versions_aids_sections_table_cells",
      "deck_versions_aids_sections_table",
      "deck_versions_aids_sections_cards",
      "deck_versions_aids_sections",
      "deck_versions_aids_answers",
      "deck_versions_aids";
  `)
}
