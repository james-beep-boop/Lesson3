import { sql } from '@payloadcms/db-postgres'

import { rowsOf, type DrizzleHandle } from './txDb'
import { deckSeries, planSeries } from './versionSeries'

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
  const uploadedPlan = sql.raw(planSeries.importedSql)
  const uploadedPresentation = sql.raw(deckSeries.importedSql)

  // If a school version was Official, fall back to the latest release in the current round.
  // Replaced releases stay in the archive, even when they have higher version numbers.
  await db.execute(sql`
    UPDATE lesson_plans p SET official_version_id = (
      SELECT id FROM lesson_bundle_versions
      WHERE lesson_plan_id = p.id AND round = p.round AND replaced_at IS NULL AND ${uploadedPlan}
      ORDER BY string_to_array(semver, '.')::numeric[] DESC LIMIT 1
    ), official_changed_by_id = NULL, official_changed_from_id = NULL, official_changed_at = NULL
    WHERE official_version_id IN (
      SELECT id FROM lesson_bundle_versions WHERE NOT (${uploadedPlan})
    )
  `)
  await db.execute(sql`
    UPDATE decks d SET official_version_id = (
      SELECT id FROM deck_versions
      WHERE deck_id = d.id AND round = d.round AND replaced_at IS NULL AND ${uploadedPresentation}
      ORDER BY string_to_array(semver, '.')::numeric[] DESC LIMIT 1
    )
    WHERE official_version_id IN (SELECT id FROM deck_versions WHERE NOT ${uploadedPresentation})
  `)
  // The recently-deleted snapshots can contain whole school versions and their authors. Queue
  // held files for the existing cleanup job, which checks for live references before unlinking.
  await db.execute(sql`
    DELETE FROM edit_recovery;
    DELETE FROM feedback_notes;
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
    DELETE FROM backup_jobs;
    DELETE FROM usage_counts;
    DELETE FROM usage_seen;
    DELETE FROM system_settings_flag_changes;
    DELETE FROM system_settings_term_corrections;
    DELETE FROM lesson_bundle_versions WHERE NOT (${uploadedPlan});
    DELETE FROM deck_versions WHERE NOT ${uploadedPresentation};
    -- ARES releases stay, but curation approvals belong to the previous school.
    UPDATE lesson_bundle_versions
      SET curation_approved_at = NULL, curation_approved_by_id = NULL, curation_decision = NULL;
    UPDATE deck_versions
      SET curation_approved_at = NULL, curation_approved_by_id = NULL, curation_decision = NULL;
    DELETE FROM users;
  `)
}
