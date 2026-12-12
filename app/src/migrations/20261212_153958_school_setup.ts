import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings"
      ADD COLUMN "ares_school_code" varchar,
      ADD COLUMN "setup_by" numeric,
      ADD COLUMN "setup_at" timestamp(3) with time zone;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings"
      DROP COLUMN "ares_school_code",
      DROP COLUMN "setup_by",
      DROP COLUMN "setup_at";`)
}
