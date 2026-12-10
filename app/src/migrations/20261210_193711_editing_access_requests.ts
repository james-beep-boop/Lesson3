import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_editing_access_requests_status" AS ENUM('pending', 'approved', 'refused');
  CREATE TABLE "editing_access_requests" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"requester_id" integer NOT NULL,
  	"subject_grade_id" integer NOT NULL,
  	"status" "enum_editing_access_requests_status" DEFAULT 'pending' NOT NULL,
  	"decided_by_id" integer,
  	"decided_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "users" ADD COLUMN "teaching_grid_completed" boolean DEFAULT false;
  UPDATE "users" SET "teaching_grid_completed" = true
    WHERE "_verified" IS TRUE AND "first_sign_in_pending" IS NOT TRUE;
  ALTER TABLE "editing_access_requests" ADD CONSTRAINT "editing_access_requests_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "editing_access_requests" ADD CONSTRAINT "editing_access_requests_subject_grade_id_subject_grades_id_fk" FOREIGN KEY ("subject_grade_id") REFERENCES "public"."subject_grades"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "editing_access_requests" ADD CONSTRAINT "editing_access_requests_decided_by_id_users_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "editing_access_requests_requester_idx" ON "editing_access_requests" USING btree ("requester_id");
  CREATE INDEX "editing_access_requests_subject_grade_idx" ON "editing_access_requests" USING btree ("subject_grade_id");
  CREATE INDEX "editing_access_requests_status_idx" ON "editing_access_requests" USING btree ("status");
  CREATE INDEX "editing_access_requests_decided_by_idx" ON "editing_access_requests" USING btree ("decided_by_id");
  CREATE INDEX "editing_access_requests_updated_at_idx" ON "editing_access_requests" USING btree ("updated_at");
  CREATE INDEX "editing_access_requests_created_at_idx" ON "editing_access_requests" USING btree ("created_at");
  CREATE UNIQUE INDEX "requester_subjectGrade_idx" ON "editing_access_requests" USING btree ("requester_id","subject_grade_id");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "editing_access_requests" CASCADE;
  ALTER TABLE "users" DROP COLUMN "teaching_grid_completed";
  DROP TYPE "public"."enum_editing_access_requests_status";`)
}
