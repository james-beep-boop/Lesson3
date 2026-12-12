import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings"
      ADD COLUMN "hardware_id" varchar,
      ADD COLUMN "copied_hardware_id" varchar;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings"
      DROP COLUMN "hardware_id",
      DROP COLUMN "copied_hardware_id";`)
}
