import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_backup_jobs_job" ADD VALUE 'setup-start';
    ALTER TYPE "public"."enum_backup_jobs_job" ADD VALUE 'usb-list';
    ALTER TYPE "public"."enum_backup_jobs_job" ADD VALUE 'setup';
    ALTER TYPE "public"."enum_backup_jobs_job" ADD VALUE 'set-time';
    ALTER TYPE "public"."enum_backup_jobs_job" ADD VALUE 'sheet-shown';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'setup-ready';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'recipient-missing';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'usb-listed';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'usb-list-failed';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'set-up';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'mismatch';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'wrong-password';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'drive-missing';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'drive-read-only';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'root-needed';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'setup-failed';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'time-set';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'time-failed';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'drive-in-use';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'drive-full';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // The older app cannot show setup jobs, so their records go with the values.
  await db.execute(sql`
    DELETE FROM "backup_jobs"
    WHERE "job" IN ('setup-start', 'usb-list', 'setup', 'set-time', 'sheet-shown');
    ALTER TABLE "backup_jobs" ALTER COLUMN "job" SET DATA TYPE text;
    ALTER TABLE "backup_jobs" ALTER COLUMN "result" SET DATA TYPE text;
    DELETE FROM "backup_jobs" WHERE "result" IN (
      'setup-ready', 'recipient-missing', 'usb-listed', 'usb-list-failed', 'set-up', 'mismatch',
      'wrong-password', 'drive-missing', 'drive-read-only', 'root-needed', 'setup-failed', 'time-set',
      'time-failed', 'drive-in-use', 'drive-full'
    );
    DROP TYPE "public"."enum_backup_jobs_job";
    DROP TYPE "public"."enum_backup_jobs_result";
    CREATE TYPE "public"."enum_backup_jobs_job" AS ENUM('backup-now', 'list', 'check');
    CREATE TYPE "public"."enum_backup_jobs_result" AS ENUM(
      'incomplete', 'disk', 'usb', 'listed', 'list-partial', 'checked', 'refused', 'busy',
      'backup-failed', 'list-failed', 'check-failed', 'key-missing', 'unavailable'
    );
    ALTER TABLE "backup_jobs" ALTER COLUMN "job" SET DATA TYPE "public"."enum_backup_jobs_job"
      USING "job"::"public"."enum_backup_jobs_job";
    ALTER TABLE "backup_jobs" ALTER COLUMN "result" SET DATA TYPE "public"."enum_backup_jobs_result"
      USING "result"::"public"."enum_backup_jobs_result";
  `)
}
