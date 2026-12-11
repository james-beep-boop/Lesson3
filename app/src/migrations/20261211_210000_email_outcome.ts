import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * Whether email is failing, and when it last failed (issue 737). Written by `lib/emailOutcome.ts`
 * after each send; read by Manage → System's Email row. A table of its own, not columns on the
 * `system_settings` global, so a settings Save can never write a stale value back over it. Additive:
 * the one row appears on the first failed send.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "email_outcome" (
  	"id" integer PRIMARY KEY NOT NULL,
  	"failing" boolean DEFAULT false NOT NULL,
  	"last_failed_at" timestamp (3) with time zone
  );`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "email_outcome";`)
}
