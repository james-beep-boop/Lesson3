import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Issue 730: the welcome tours a user finished or skipped, kept on the account so they count on every
// device. Additive; every existing account starts with none, and a browser that already remembers a
// tour copies it to the account on its next page load.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "users_editing_tours_seen" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"subject_grade_id" numeric NOT NULL
  );
  
  ALTER TABLE "users" ADD COLUMN "tour_seen_at" timestamp(3) with time zone;
  ALTER TABLE "users_editing_tours_seen" ADD CONSTRAINT "users_editing_tours_seen_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "users_editing_tours_seen_order_idx" ON "users_editing_tours_seen" USING btree ("_order");
  CREATE INDEX "users_editing_tours_seen_parent_id_idx" ON "users_editing_tours_seen" USING btree ("_parent_id");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "users_editing_tours_seen" CASCADE;
  ALTER TABLE "users" DROP COLUMN "tour_seen_at";`)
}
