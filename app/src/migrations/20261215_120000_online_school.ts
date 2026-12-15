import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Offline or Online school (issue 897). A server that already has accounts keeps everything it shows
// today (Online); a new, empty database reads Offline until the setup form records the choice.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings" ADD COLUMN "features_online_school" boolean DEFAULT false;
    UPDATE "system_settings" SET "features_online_school" = true WHERE EXISTS (SELECT 1 FROM "users");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings" DROP COLUMN "features_online_school";
  `)
}
