import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Issue 653: the `prewarmDeckArtifacts` job task (`jobs/prewarmDeckArtifacts.ts`) adds a value to
// Payload's job task-slug enums.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'prewarmDeckArtifacts';
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'prewarmDeckArtifacts';
  `)
}

/**
 * Rolling back removes the value by casting the columns back to the reduced enums. Leftover prewarm
 * rows would block that cast, and after the rollback no task could run them, so delete them first.
 * They only ever fill the download cache; nothing is lost. The pending-export unique index compares
 * `task_slug` with an enum literal, so it is dropped around the type change and made again unchanged
 * (definition from `20260812_180000_dedupe_pending_export_jobs`).
 */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DELETE FROM "payload_jobs_log" WHERE "task_slug" = 'prewarmDeckArtifacts';
    DELETE FROM "payload_jobs" WHERE "task_slug" = 'prewarmDeckArtifacts';
    DROP INDEX IF EXISTS "payload_jobs_generate_version_artifact_pending_unique";
    ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
    DROP TYPE "public"."enum_payload_jobs_log_task_slug";
    CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'generateVersionArtifact', 'emailVersionArtifact', 'expireEditRecovery', 'messagePing', 'passwordResetEmail');
    ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
    ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
    DROP TYPE "public"."enum_payload_jobs_task_slug";
    CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'generateVersionArtifact', 'emailVersionArtifact', 'expireEditRecovery', 'messagePing', 'passwordResetEmail');
    ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
    CREATE UNIQUE INDEX "payload_jobs_generate_version_artifact_pending_unique"
    ON "payload_jobs" (("input" ->> 'versionId'), ("input" ->> 'kind'))
    WHERE "task_slug" = 'generateVersionArtifact'
      AND "completed_at" IS NULL
      AND "has_error" IS NOT TRUE
      AND "input" ->> 'versionId' IS NOT NULL
      AND "input" ->> 'kind' IS NOT NULL;
  `)
}
