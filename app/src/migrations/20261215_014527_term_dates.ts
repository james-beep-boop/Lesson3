import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Term dates (issue 878): a school's corrections to the shipped term dates, and unique users per term.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TYPE "public"."enum_usage_counts_period_kind" ADD VALUE 'term';
    ALTER TYPE "public"."enum_usage_seen_period_kind" ADD VALUE 'term';
    CREATE TABLE "system_settings_term_corrections" (
      "_order" integer NOT NULL,
      "_parent_id" integer NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "year" numeric NOT NULL,
      "term" numeric NOT NULL,
      "start" varchar NOT NULL,
      "end" varchar NOT NULL
    );
    ALTER TABLE "system_settings_term_corrections" ADD CONSTRAINT "system_settings_term_corrections_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."system_settings"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "system_settings_term_corrections_order_idx" ON "system_settings_term_corrections" USING btree ("_order");
    CREATE INDEX "system_settings_term_corrections_parent_id_idx" ON "system_settings_term_corrections" USING btree ("_parent_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // The older app has no term period: its rows go before the type loses the value.
  await db.execute(sql`
    DROP TABLE "system_settings_term_corrections" CASCADE;
    DELETE FROM "usage_counts" WHERE "period_kind" = 'term';
    DELETE FROM "usage_seen" WHERE "period_kind" = 'term';
    ALTER TABLE "usage_counts" ALTER COLUMN "period_kind" SET DATA TYPE text;
    DROP TYPE "public"."enum_usage_counts_period_kind";
    CREATE TYPE "public"."enum_usage_counts_period_kind" AS ENUM('week', 'year');
    ALTER TABLE "usage_counts" ALTER COLUMN "period_kind" SET DATA TYPE "public"."enum_usage_counts_period_kind" USING "period_kind"::"public"."enum_usage_counts_period_kind";
    ALTER TABLE "usage_seen" ALTER COLUMN "period_kind" SET DATA TYPE text;
    DROP TYPE "public"."enum_usage_seen_period_kind";
    CREATE TYPE "public"."enum_usage_seen_period_kind" AS ENUM('week', 'year');
    ALTER TABLE "usage_seen" ALTER COLUMN "period_kind" SET DATA TYPE "public"."enum_usage_seen_period_kind" USING "period_kind"::"public"."enum_usage_seen_period_kind";
  `)
}
