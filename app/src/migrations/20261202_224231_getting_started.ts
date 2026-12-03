import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "users_admin_grant_reads" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"subject_grade_id" numeric NOT NULL,
  	"granted_at" timestamp(3) with time zone NOT NULL
  );

  ALTER TABLE "users" ADD COLUMN "site_welcome_read" boolean DEFAULT false;
  ALTER TABLE "users" ADD COLUMN "admin_welcome_deferred_at" timestamp(3) with time zone;
  ALTER TABLE "system_settings" ADD COLUMN "getting_started_finished" boolean DEFAULT false;
  ALTER TABLE "system_settings" ADD COLUMN "getting_started_panel_hidden" boolean DEFAULT false;
  ALTER TABLE "system_settings" ADD COLUMN "getting_started_download" boolean DEFAULT false;
  ALTER TABLE "system_settings" ADD COLUMN "getting_started_subject_admins" boolean DEFAULT false;
  ALTER TABLE "system_settings" ADD COLUMN "getting_started_discussions" boolean DEFAULT false;
  ALTER TABLE "users_admin_grant_reads" ADD CONSTRAINT "users_admin_grant_reads_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "users_admin_grant_reads_order_idx" ON "users_admin_grant_reads" USING btree ("_order");
  CREATE INDEX "users_admin_grant_reads_parent_id_idx" ON "users_admin_grant_reads" USING btree ("_parent_id");

  UPDATE "system_settings"
    SET "getting_started_finished" = true
    WHERE EXISTS (SELECT 1 FROM "lesson_plans")
       OR EXISTS (SELECT 1 FROM "users" OFFSET 1);

  UPDATE "users"
    SET "site_welcome_read" = true
    WHERE EXISTS (SELECT 1 FROM "system_settings" WHERE "getting_started_finished" = true)
      AND EXISTS (
        SELECT 1 FROM "users_roles"
        WHERE "users_roles"."parent_id" = "users"."id"
          AND "users_roles"."value" = 'siteAdmin'
      );

  -- Existing subject-grade administrators only see the dialog when they receive a new grant.
  INSERT INTO "users_admin_grant_reads" ("_order", "_parent_id", "id", "subject_grade_id", "granted_at")
    SELECT "_order", "_parent_id", "id", "subject_grade_id", "granted_at"
      FROM "users_assignments"
      WHERE "role" = 'subjectAdmin' AND "subject_grade_id" IS NOT NULL AND "granted_at" IS NOT NULL;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "users_admin_grant_reads" CASCADE;
  ALTER TABLE "users" DROP COLUMN "site_welcome_read";
  ALTER TABLE "users" DROP COLUMN "admin_welcome_deferred_at";
  ALTER TABLE "system_settings" DROP COLUMN "getting_started_finished";
  ALTER TABLE "system_settings" DROP COLUMN "getting_started_panel_hidden";
  ALTER TABLE "system_settings" DROP COLUMN "getting_started_download";
  ALTER TABLE "system_settings" DROP COLUMN "getting_started_subject_admins";
  ALTER TABLE "system_settings" DROP COLUMN "getting_started_discussions";`)
}
