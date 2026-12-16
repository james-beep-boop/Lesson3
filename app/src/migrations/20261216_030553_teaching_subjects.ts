import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "users_rels" (
      "id" serial PRIMARY KEY NOT NULL,
      "order" integer,
      "parent_id" integer NOT NULL,
      "path" varchar NOT NULL,
      "subject_grades_id" integer
    );
    ALTER TABLE "users_rels" ADD CONSTRAINT "users_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "users_rels" ADD CONSTRAINT "users_rels_subject_grades_fk" FOREIGN KEY ("subject_grades_id") REFERENCES "public"."subject_grades"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "users_rels_order_idx" ON "users_rels" USING btree ("order");
    CREATE INDEX "users_rels_parent_idx" ON "users_rels" USING btree ("parent_id");
    CREATE INDEX "users_rels_path_idx" ON "users_rels" USING btree ("path");
    CREATE INDEX "users_rels_subject_grades_id_idx" ON "users_rels" USING btree ("subject_grades_id");

    WITH known_subjects AS (
      SELECT "_parent_id" AS user_id, "subject_grade_id" FROM "users_assignments"
      WHERE "role" IN ('editor', 'subjectAdmin') AND "subject_grade_id" IS NOT NULL
      UNION
      SELECT "requester_id", "subject_grade_id" FROM "editing_access_requests"
    )
    INSERT INTO "users_rels" ("order", "parent_id", "path", "subject_grades_id")
      SELECT row_number() OVER (PARTITION BY user_id ORDER BY subject_grade_id),
        user_id, 'teaches', subject_grade_id
      FROM known_subjects
      WHERE NOT EXISTS (
        SELECT 1 FROM "users_roles" WHERE "parent_id" = user_id AND "value" = 'siteAdmin'
      );
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`DROP TABLE "users_rels";`)
}
