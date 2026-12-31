import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'usb-earlier-key';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'usb-key-missing';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'usb-no-recovery-key';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'usb-keys-unverified';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'usb-ares-key-changed';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'usb-keys-conflict';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'disk-keys-conflict';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'remote-keys-conflict';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'earlier-key-mismatch';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'usb-move-failed';
    ALTER TYPE "public"."enum_backup_jobs_result" ADD VALUE 'setup-installation-changed';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE backup_jobs ALTER COLUMN result TYPE text;
    UPDATE backup_jobs SET result = 'setup-failed' WHERE result IN (
      'usb-earlier-key', 'usb-key-missing', 'usb-no-recovery-key', 'usb-keys-unverified', 'usb-ares-key-changed',
      'usb-keys-conflict', 'disk-keys-conflict', 'remote-keys-conflict', 'earlier-key-mismatch',
      'usb-move-failed', 'setup-installation-changed'
    );
    DROP TYPE enum_backup_jobs_result;
    CREATE TYPE enum_backup_jobs_result AS ENUM (
      'incomplete', 'disk', 'usb', 'listed', 'list-partial', 'checked',
      'refused', 'busy', 'backup-failed', 'list-failed', 'check-failed', 'key-missing',
      'unavailable', 'setup-ready', 'recipient-missing', 'usb-listed', 'usb-list-failed', 'set-up',
      'mismatch', 'wrong-password', 'drive-missing', 'drive-read-only', 'root-needed', 'setup-failed',
      'time-set', 'time-failed', 'drive-in-use', 'drive-full'
    );
    ALTER TABLE backup_jobs ALTER COLUMN result TYPE enum_backup_jobs_result
      USING result::enum_backup_jobs_result;
  `)
}
