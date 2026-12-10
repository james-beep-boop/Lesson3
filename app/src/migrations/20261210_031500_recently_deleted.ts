import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'purgeDeletedItems' BEFORE 'messagePing';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'purgeDeletedItems' BEFORE 'messagePing';
  CREATE TABLE "recently_deleted" (
    "id" uuid PRIMARY KEY NOT NULL,
    "kind" text NOT NULL,
    "subject_grade" integer NOT NULL,
    "author" integer,
    "title" text NOT NULL,
    "semver" text,
    "deleted_by" text,
    "deleted_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
    "snapshot" jsonb NOT NULL
  );

  CREATE TABLE "recently_deleted_files" (
    "filename" text PRIMARY KEY NOT NULL,
    "item_id" uuid NOT NULL
  );

  CREATE TABLE "recently_deleted_file_cleanup" (
    "filename" text PRIMARY KEY NOT NULL
  );

  ALTER TABLE "recently_deleted_files" ADD CONSTRAINT "recently_deleted_files_item_id_recently_deleted_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."recently_deleted"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "recently_deleted_deleted_at_idx" ON "recently_deleted" USING btree ("deleted_at");
  CREATE INDEX "recently_deleted_files_item_id_idx" ON "recently_deleted_files" USING btree ("item_id");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM recently_deleted) OR EXISTS (SELECT 1 FROM recently_deleted_file_cleanup) THEN
        RAISE EXCEPTION 'Restore a pre-migration backup to roll back while deleted items or file cleanup are pending';
      END IF;
    END $$;
  DROP TABLE "recently_deleted_files", "recently_deleted", "recently_deleted_file_cleanup";
  DELETE FROM "payload_jobs" WHERE "task_slug" = 'purgeDeletedItems';
  DELETE FROM "payload_jobs_log" WHERE "task_slug" = 'purgeDeletedItems';
  DROP INDEX IF EXISTS "payload_jobs_generate_version_artifact_pending_unique";
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'generateVersionArtifact', 'emailVersionArtifact', 'expireEditRecovery', 'messagePing', 'passwordResetEmail', 'accountConfirmationEmail', 'prewarmDeckArtifacts');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'generateVersionArtifact', 'emailVersionArtifact', 'expireEditRecovery', 'messagePing', 'passwordResetEmail', 'accountConfirmationEmail', 'prewarmDeckArtifacts');
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
  CREATE UNIQUE INDEX "payload_jobs_generate_version_artifact_pending_unique"
    ON "payload_jobs" (("input" ->> 'versionId'), ("input" ->> 'kind'))
    WHERE "task_slug" = 'generateVersionArtifact'
      AND "completed_at" IS NULL
      AND "has_error" IS NOT TRUE
      AND "input" ->> 'versionId' IS NOT NULL
      AND "input" ->> 'kind' IS NOT NULL;`)
}
