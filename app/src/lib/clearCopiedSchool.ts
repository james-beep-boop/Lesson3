import { sql } from '@payloadcms/db-postgres'

import { rowsOf, type DrizzleHandle } from './txDb'

/**
 * Freeze writes before the host takes its independent pg_dump snapshot. SHARE ROW EXCLUSIVE
 * permits the backup's read locks while preventing both existing writers and new writes.
 */
export async function lockSchoolForBackup(db: DrizzleHandle): Promise<void> {
  await db.execute(sql`SET LOCAL lock_timeout = '5s'`)
  const tables = rowsOf(
    await db.execute(sql`SELECT tablename FROM pg_catalog.pg_tables
      WHERE schemaname = 'public' ORDER BY tablename`),
  )
  await db.execute(
    sql`LOCK TABLE ${sql.join(
      tables.map(({ tablename }) => sql`public.${sql.identifier(String(tablename))}`),
      sql`, `,
    )} IN SHARE ROW EXCLUSIVE MODE`,
  )
}

export async function clearCopiedSchool(db: DrizzleHandle): Promise<void> {
  // Historical presentation uploads predate fingerprints. Imports always make version 1.0.0,
  // and ordinary saves fork from that version with a higher number.
  const uploadedPresentation = sql`(
    release_fingerprint IS NOT NULL OR
    (semver = '1.0.0' AND source_version_id IS NULL AND author_id IS NULL)
  )`

  // If a school version was Official, put the latest retained release in its place. Otherwise
  // preserve the existing Official choice. Leave a plan without releases with no Official version.
  await db.execute(sql`
    UPDATE lesson_plans p SET official_version_id = (
      SELECT id FROM lesson_bundle_versions
      WHERE lesson_plan_id = p.id AND release_fingerprint IS NOT NULL
      ORDER BY string_to_array(semver, '.')::numeric[] DESC LIMIT 1
    ), official_changed_by_id = NULL, official_changed_from_id = NULL, official_changed_at = NULL
    WHERE official_version_id IN (
      SELECT id FROM lesson_bundle_versions WHERE release_fingerprint IS NULL
    )
  `)
  await db.execute(sql`
    UPDATE decks d SET official_version_id = (
      SELECT id FROM deck_versions WHERE deck_id = d.id AND ${uploadedPresentation}
      ORDER BY string_to_array(semver, '.')::numeric[] DESC LIMIT 1
    )
    WHERE official_version_id IN (SELECT id FROM deck_versions WHERE NOT ${uploadedPresentation})
  `)
  // The recently-deleted snapshots can contain whole school versions and their authors. Queue
  // held files for the existing cleanup job, which checks for live references before unlinking.
  await db.execute(sql`
    DELETE FROM edit_recovery;
    DELETE FROM discussion_participation;
    DELETE FROM discussion_replies;
    DELETE FROM discussion_topics;
    DELETE FROM messages;
    DELETE FROM favorites;
    DELETE FROM editing_access_requests;
    DELETE FROM payload_jobs;
    DELETE FROM payload_jobs_stats;
    DELETE FROM payload_preferences;
    DELETE FROM payload_locked_documents;
    INSERT INTO recently_deleted_file_cleanup (filename)
      SELECT filename FROM recently_deleted_files ON CONFLICT DO NOTHING;
    DELETE FROM recently_deleted;
    DELETE FROM rate_limit_counters;
    DELETE FROM email_outcome;
    DELETE FROM system_settings_flag_changes;
    DELETE FROM lesson_bundle_versions WHERE release_fingerprint IS NULL;
    DELETE FROM deck_versions WHERE NOT ${uploadedPresentation};
    DELETE FROM users;
  `)
}
