import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "lesson_plans" ADD COLUMN "ares_unit_id" varchar;
    ALTER TABLE "lesson_bundle_versions" ADD COLUMN "meta_unit_id" varchar,
      ADD COLUMN "ares_identity_release_id" varchar, ADD COLUMN "ares_identity_release_date" varchar;
    ALTER TABLE "lesson_bundle_versions_lessons" ADD COLUMN "lesson_id" varchar;

    CREATE TABLE "lesson_plans_ares_lessons" (
      "_order" integer NOT NULL,
      "_parent_id" integer NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "lesson_id" varchar NOT NULL,
      CONSTRAINT "lesson_plans_ares_lessons_parent_id_fk" FOREIGN KEY ("_parent_id")
        REFERENCES "public"."lesson_plans"("id") ON DELETE cascade ON UPDATE no action
    );
    CREATE INDEX "lesson_plans_ares_lessons_order_idx" ON "lesson_plans_ares_lessons" ("_order");
    CREATE INDEX "lesson_plans_ares_lessons_parent_id_idx" ON "lesson_plans_ares_lessons" ("_parent_id");
    CREATE UNIQUE INDEX "lesson_plans_ares_lessons_lesson_id_idx" ON "lesson_plans_ares_lessons" ("lesson_id");
    CREATE UNIQUE INDEX "lesson_plans_ares_unit_id_idx" ON "lesson_plans" ("ares_unit_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE "lesson_plans_ares_lessons";
    ALTER TABLE "lesson_plans" DROP COLUMN "ares_unit_id";
    ALTER TABLE "lesson_bundle_versions" DROP COLUMN "meta_unit_id",
      DROP COLUMN "ares_identity_release_id", DROP COLUMN "ares_identity_release_date";
    ALTER TABLE "lesson_bundle_versions_lessons" DROP COLUMN "lesson_id";
  `)
}
