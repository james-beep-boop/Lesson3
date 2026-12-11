import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * When email last went out, and when it last failed (issue 737). Written by `lib/emailOutcome.ts`
 * after every send; read by Manage → System's Email row. Additive: both columns start empty.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "system_settings" ADD COLUMN "email_last_sent_at" timestamp(3) with time zone;
  ALTER TABLE "system_settings" ADD COLUMN "email_last_failed_at" timestamp(3) with time zone;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "system_settings" DROP COLUMN "email_last_sent_at";
  ALTER TABLE "system_settings" DROP COLUMN "email_last_failed_at";`)
}
