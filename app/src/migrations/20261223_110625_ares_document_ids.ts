import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "lesson_bundle_versions"
      ADD COLUMN "meta_documents_lesson_sequence" varchar,
      ADD COLUMN "meta_documents_final_explanation" varchar,
      ADD COLUMN "meta_documents_final_explanation_teacher_key" varchar,
      ADD COLUMN "meta_documents_summary_table" varchar,
      ADD COLUMN "meta_documents_student_summary_table" varchar,
      ADD COLUMN "meta_documents_compact_teacher_guide" varchar;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "lesson_bundle_versions"
      DROP COLUMN "meta_documents_lesson_sequence",
      DROP COLUMN "meta_documents_final_explanation",
      DROP COLUMN "meta_documents_final_explanation_teacher_key",
      DROP COLUMN "meta_documents_summary_table",
      DROP COLUMN "meta_documents_student_summary_table",
      DROP COLUMN "meta_documents_compact_teacher_guide";
  `)
}
