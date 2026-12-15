import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Offline or Online school (issue 897). A server that already has an account keeps everything it
// shows today (Online); any other database reads Offline until the setup form records the choice.
//
// The row's age is not used. A new database and one set up on an earlier release (with no account
// yet) both reach this migration with the same rows, so the migration cannot tell them apart. The
// second kind reads Offline until setup chooses, which is the same as a new database.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings" ADD COLUMN "features_online_school" boolean DEFAULT false;
    UPDATE "system_settings" SET "features_online_school" = true
      WHERE EXISTS (SELECT 1 FROM "users");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings" DROP COLUMN "features_online_school";
  `)
}
