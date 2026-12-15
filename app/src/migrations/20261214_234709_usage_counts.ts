import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Usage counts (issue 877): the weekly counts, the seen list behind unique users, and the nightly task.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_usage_counts_action" AS ENUM('plan-opened', 'lesson-opened', 'presentation-viewed', 'download-word', 'download-pdf', 'download-presentation', 'download-quick-check', 'download-answer-key', 'download-other', 'emailed', 'edit-saved', 'forum-post', 'favourite-added', 'sign-in', 'unique-users', 'unique-users-so-far', 'counting-started');
    CREATE TYPE "public"."enum_usage_counts_period_kind" AS ENUM('week', 'year');
    CREATE TYPE "public"."enum_usage_seen_period_kind" AS ENUM('week', 'year');
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'usageCounts';
    ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'usageCounts';
    CREATE TABLE "usage_counts" (
      "id" serial PRIMARY KEY NOT NULL,
      "key" varchar NOT NULL,
      "week" varchar NOT NULL,
      "action" "enum_usage_counts_action" NOT NULL,
      "period_kind" "enum_usage_counts_period_kind",
      "period_start" varchar,
      "subject_grade" numeric,
      "plan_key" varchar,
      "lesson_key" varchar,
      "count" numeric NOT NULL
    );
    CREATE TABLE "usage_seen" (
      "id" serial PRIMARY KEY NOT NULL,
      "key" varchar NOT NULL,
      "period_kind" "enum_usage_seen_period_kind" NOT NULL,
      "period_start" varchar NOT NULL,
      "subject_grade" numeric,
      "user" numeric NOT NULL,
      "first_week" varchar NOT NULL
    );
    CREATE UNIQUE INDEX "usage_counts_key_idx" ON "usage_counts" USING btree ("key");
    CREATE INDEX "usage_counts_week_idx" ON "usage_counts" USING btree ("week");
    CREATE UNIQUE INDEX "usage_seen_key_idx" ON "usage_seen" USING btree ("key");
    CREATE INDEX "periodKind_periodStart_idx" ON "usage_seen" USING btree ("period_kind","period_start");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Remove jobs the older app cannot run, and restore the existing pending-export index after
  // changing its task_slug column's enum type.
  await db.execute(sql`
    DROP TABLE "usage_counts";
    DROP TABLE "usage_seen";
    DELETE FROM "payload_jobs_log" WHERE "task_slug" = 'usageCounts';
    DELETE FROM "payload_jobs" WHERE "task_slug" = 'usageCounts';
    DROP INDEX IF EXISTS "payload_jobs_generate_version_artifact_pending_unique";
    ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
    DROP TYPE "public"."enum_payload_jobs_log_task_slug";
    CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'generateVersionArtifact', 'emailVersionArtifact', 'expireEditRecovery', 'purgeDeletedItems', 'messagePing', 'passwordResetEmail', 'accountConfirmationEmail', 'prewarmDeckArtifacts', 'warmLessonPlans', 'setupTeachingMaterials', 'aresUpload');
    ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
    ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
    DROP TYPE "public"."enum_payload_jobs_task_slug";
    CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'generateVersionArtifact', 'emailVersionArtifact', 'expireEditRecovery', 'purgeDeletedItems', 'messagePing', 'passwordResetEmail', 'accountConfirmationEmail', 'prewarmDeckArtifacts', 'warmLessonPlans', 'setupTeachingMaterials', 'aresUpload');
    ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
    CREATE UNIQUE INDEX "payload_jobs_generate_version_artifact_pending_unique"
    ON "payload_jobs" (("input" ->> 'versionId'), ("input" ->> 'kind'))
    WHERE "task_slug" = 'generateVersionArtifact'
      AND "completed_at" IS NULL
      AND "has_error" IS NOT TRUE
      AND "input" ->> 'versionId' IS NOT NULL
      AND "input" ->> 'kind' IS NOT NULL;
    DROP TYPE "public"."enum_usage_counts_action";
    DROP TYPE "public"."enum_usage_counts_period_kind";
    DROP TYPE "public"."enum_usage_seen_period_kind";
  `)
}
