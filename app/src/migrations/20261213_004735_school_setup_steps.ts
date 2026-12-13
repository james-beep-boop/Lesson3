import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'setupTeachingMaterials';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'setupTeachingMaterials';
  ALTER TABLE "lesson_bundle_versions" ADD COLUMN "setup_file_date" varchar;
  ALTER TABLE "supporting_files" ADD COLUMN "ares_release_date" varchar;
  ALTER TABLE "supporting_files" ADD COLUMN "setup_file_date" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "ares_release_date" varchar;
  ALTER TABLE "deck_versions" ADD COLUMN "setup_file_date" varchar;
  ALTER TABLE "system_settings" ADD COLUMN "setup_finished_at" timestamp(3) with time zone;
  ALTER TABLE "system_settings" ADD COLUMN "setup_materials_job_id" numeric;
  ALTER TABLE "system_settings" ADD COLUMN "setup_materials_skipped" boolean;
  ALTER TABLE "system_settings" ADD COLUMN "setup_preparation" jsonb;
  ALTER TABLE "system_settings" ADD COLUMN "setup_teachers_added" numeric;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DELETE FROM "payload_jobs_log" WHERE "task_slug" = 'setupTeachingMaterials';
    DELETE FROM "payload_jobs" WHERE "task_slug" = 'setupTeachingMaterials';
    DROP INDEX IF EXISTS "payload_jobs_generate_version_artifact_pending_unique";
    ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'generateVersionArtifact', 'emailVersionArtifact', 'expireEditRecovery', 'purgeDeletedItems', 'messagePing', 'passwordResetEmail', 'accountConfirmationEmail', 'prewarmDeckArtifacts', 'warmLessonPlans');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'generateVersionArtifact', 'emailVersionArtifact', 'expireEditRecovery', 'purgeDeletedItems', 'messagePing', 'passwordResetEmail', 'accountConfirmationEmail', 'prewarmDeckArtifacts', 'warmLessonPlans');
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
  CREATE UNIQUE INDEX "payload_jobs_generate_version_artifact_pending_unique"
    ON "payload_jobs" (("input" ->> 'versionId'), ("input" ->> 'kind'))
    WHERE "task_slug" = 'generateVersionArtifact' AND "completed_at" IS NULL
      AND "has_error" IS NOT TRUE
      AND "input" ->> 'versionId' IS NOT NULL AND "input" ->> 'kind' IS NOT NULL;
  ALTER TABLE "lesson_bundle_versions" DROP COLUMN "setup_file_date";
  ALTER TABLE "supporting_files" DROP COLUMN "ares_release_date";
  ALTER TABLE "supporting_files" DROP COLUMN "setup_file_date";
  ALTER TABLE "deck_versions" DROP COLUMN "ares_release_date";
  ALTER TABLE "deck_versions" DROP COLUMN "setup_file_date";
  ALTER TABLE "system_settings" DROP COLUMN "setup_finished_at";
  ALTER TABLE "system_settings" DROP COLUMN "setup_materials_job_id";
  ALTER TABLE "system_settings" DROP COLUMN "setup_materials_skipped";
  ALTER TABLE "system_settings" DROP COLUMN "setup_preparation";
  ALTER TABLE "system_settings" DROP COLUMN "setup_teachers_added";`)
}
