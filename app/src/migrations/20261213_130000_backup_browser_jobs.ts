import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_backup_jobs_job" AS ENUM('backup-now', 'list', 'check');
    CREATE TYPE "public"."enum_backup_jobs_result" AS ENUM(
      'incomplete', 'disk', 'usb', 'listed', 'list-partial', 'checked', 'refused', 'busy',
      'backup-failed', 'list-failed', 'check-failed', 'key-missing', 'unavailable'
    );
    CREATE TABLE "backup_jobs" (
      "id" serial PRIMARY KEY NOT NULL,
      "actor" varchar NOT NULL,
      "actor_id" numeric NOT NULL,
      "job" "enum_backup_jobs_job" NOT NULL,
      "result" "enum_backup_jobs_result" NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE INDEX "backup_jobs_updated_at_idx" ON "backup_jobs" USING btree ("updated_at");
    CREATE INDEX "backup_jobs_created_at_idx" ON "backup_jobs" USING btree ("created_at");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP TABLE "backup_jobs";
    DROP TYPE "public"."enum_backup_jobs_job";
    DROP TYPE "public"."enum_backup_jobs_result";
  `)
}
