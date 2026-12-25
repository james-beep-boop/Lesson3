import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "recently_deleted" ADD COLUMN "replaced" boolean DEFAULT false NOT NULL;
    UPDATE "recently_deleted" SET "replaced" = true
      WHERE (snapshot -> kind -> 0 ->> 'replacedAt') IS NOT NULL;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`ALTER TABLE "recently_deleted" DROP COLUMN "replaced";`)
}
