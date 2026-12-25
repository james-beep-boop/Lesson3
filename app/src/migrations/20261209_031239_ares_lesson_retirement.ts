import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "lesson_plans_ares_lessons" ADD COLUMN "retired" boolean DEFAULT false;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM lesson_plans_ares_lessons WHERE retired) THEN
        RAISE EXCEPTION 'Restore a pre-migration backup to roll back recorded ARES lesson retirements';
      END IF;
    END $$;
    ALTER TABLE "lesson_plans_ares_lessons" DROP COLUMN "retired";`)
}
