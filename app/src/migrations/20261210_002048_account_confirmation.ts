import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'accountConfirmationEmail' BEFORE 'prewarmDeckArtifacts';
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'accountConfirmationEmail' BEFORE 'prewarmDeckArtifacts';
    ALTER TABLE "system_settings" ADD COLUMN "features_email_confirmation" boolean DEFAULT false;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // The old app cannot run this task. Accounts and their confirmation tokens stay in users.
  // The pending-export index depends on the old task enum and must be rebuilt around the cast.
  await db.execute(sql`
  DELETE FROM "payload_jobs_log" WHERE "task_slug" = 'accountConfirmationEmail';
  DELETE FROM "payload_jobs" WHERE "task_slug" = 'accountConfirmationEmail';
  DROP INDEX IF EXISTS "payload_jobs_generate_version_artifact_pending_unique";
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'generateVersionArtifact', 'emailVersionArtifact', 'expireEditRecovery', 'messagePing', 'passwordResetEmail', 'prewarmDeckArtifacts');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'generateVersionArtifact', 'emailVersionArtifact', 'expireEditRecovery', 'messagePing', 'passwordResetEmail', 'prewarmDeckArtifacts');
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
  CREATE UNIQUE INDEX "payload_jobs_generate_version_artifact_pending_unique"
    ON "payload_jobs" (("input" ->> 'versionId'), ("input" ->> 'kind'))
    WHERE "task_slug" = 'generateVersionArtifact'
      AND "completed_at" IS NULL
      AND "has_error" IS NOT TRUE
      AND "input" ->> 'versionId' IS NOT NULL
      AND "input" ->> 'kind' IS NOT NULL;
  ALTER TABLE "system_settings" DROP COLUMN "features_email_confirmation";
  `)
}
