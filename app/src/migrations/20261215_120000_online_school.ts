import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Offline or Online school (issue 897). A server that existed before this upgrade keeps everything
// it shows today (Online); a new database reads Offline until the setup form records the choice.
//
// "Existed before": it has an account, or its settings row is more than an hour old. On a new
// database an earlier migration of this same run created that row seconds ago, so the age tells a
// new database from one set up on an earlier release where nobody has registered yet.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings" ADD COLUMN "features_online_school" boolean DEFAULT false;
    UPDATE "system_settings" SET "features_online_school" = true
      WHERE EXISTS (SELECT 1 FROM "users") OR "created_at" < now() - interval '1 hour';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings" DROP COLUMN "features_online_school";
  `)
}
