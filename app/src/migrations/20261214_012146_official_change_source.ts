import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TYPE "public"."enum_lesson_plans_official_change_source" AS ENUM('upload', 'manual');
    ALTER TABLE "lesson_plans" ADD COLUMN "official_change_source" "enum_lesson_plans_official_change_source";
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "lesson_plans" DROP COLUMN "official_change_source";
    DROP TYPE "public"."enum_lesson_plans_official_change_source";
  `)
}
