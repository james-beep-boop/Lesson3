import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * Gives this database its supporting files storage key (issue 537): the name of its folder under
 * `ARTIFACT_CACHE_DIR/supporting-files/`, which used to be the database's OID. Why a key, and why one
 * per database: `src/lib/supportingFileStorage.ts`.
 *
 * `IF NOT EXISTS` and `ON CONFLICT DO NOTHING` because restore-db.sh creates the same table, with a
 * fresh key, in every database it restores, before this migration runs there. A key already present is
 * kept: replacing it would point the database at an empty folder. The DDL is written out here so this
 * migration stays fixed if other code changes; `tests/unit/supportingFileStorage.spec.ts` checks it
 * matches restore-db.sh and the drizzle table.
 *
 * The files are not moved here: the `migrate` service has no access to the file volume. This records
 * the folder they are in now, `<oid>` (`legacy_folder`), and the app moves that folder to `<key>` when
 * it starts (`setSupportingFileDirectory`), then clears the record. It is recorded rather than worked
 * out from the OID later because the OID changes if the database moves before the app starts.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "supporting_files_storage" (
      "id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
      "storage_key" uuid NOT NULL,
      "legacy_folder" text,
      CONSTRAINT "supporting_files_storage_one_row" CHECK (id = 1)
    );
    INSERT INTO "supporting_files_storage" ("id", "storage_key", "legacy_folder")
      SELECT 1, gen_random_uuid(), oid::text FROM pg_database WHERE datname = current_database()
      ON CONFLICT DO NOTHING;
  `)
}

/**
 * Drops the key. ⚑ The files stay in `supporting-files/<key>`: software from before this migration
 * looks in `supporting-files/<oid>`, so rename the folder back by hand before running it, or its
 * supporting files and deck pictures will be missing.
 */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`DROP TABLE IF EXISTS "supporting_files_storage";`)
}
