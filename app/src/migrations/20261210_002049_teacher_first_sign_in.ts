import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "users"
      ADD COLUMN "first_sign_in_pending" boolean,
      ADD COLUMN "first_sign_in_hash" varchar,
      ADD COLUMN "first_sign_in_nonce" varchar,
      ADD COLUMN "first_sign_in_expires_at" timestamp(3) with time zone,
      ADD COLUMN "first_sign_in_attempts" numeric;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM users WHERE first_sign_in_pending) THEN
        RAISE EXCEPTION 'Complete first sign-in for imported teachers before removing their sign-in codes';
      END IF;
    END $$;
    ALTER TABLE "users"
      DROP COLUMN "first_sign_in_pending",
      DROP COLUMN "first_sign_in_hash",
      DROP COLUMN "first_sign_in_nonce",
      DROP COLUMN "first_sign_in_expires_at",
      DROP COLUMN "first_sign_in_attempts";
  `)
}
