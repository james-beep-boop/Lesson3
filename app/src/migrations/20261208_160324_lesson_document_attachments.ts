import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "decks" ALTER COLUMN "lesson_number" DROP NOT NULL;
  ALTER TABLE "supporting_files" ADD COLUMN "lesson_key" varchar;
  ALTER TABLE "decks" ADD COLUMN "lesson_key" varchar;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM decks WHERE lesson_key IS NOT NULL)
      OR EXISTS (SELECT 1 FROM supporting_files WHERE lesson_key IS NOT NULL) THEN
      RAISE EXCEPTION 'Restore a pre-migration backup to roll back lesson attachment tracking';
    END IF;
  END $$;
  DELETE FROM lesson_bundle_versions_texts WHERE path = 'lessonKeys';
  ALTER TABLE "decks" ALTER COLUMN "lesson_number" SET NOT NULL;
  ALTER TABLE "supporting_files" DROP COLUMN "lesson_key";
  ALTER TABLE "decks" DROP COLUMN "lesson_key";`)
}
