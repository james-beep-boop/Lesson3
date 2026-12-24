import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// "Classroom Navigator is installed on this server" (issue 1088). On for new and existing servers:
// Postgres fills an added column's DEFAULT into every existing row, so the settings row of a server
// that is already running reads true too. A Site Administrator turns it off in Manage → System.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings" ADD COLUMN "features_classroom_manager" boolean DEFAULT true;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "system_settings" DROP COLUMN "features_classroom_manager";
  `)
}
