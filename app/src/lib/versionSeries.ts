/** Identity and storage shared by the version workflows for plans and decks. */
export const planSeries = {
  parent: 'lesson-plans',
  versions: 'lesson-bundle-versions',
  parentKey: 'lessonPlan',
  table: 'lesson_plans',
  versionsTable: 'lesson_bundle_versions',
  parentColumn: 'lesson_plan_id',
  label: 'lesson plan',
  // The unique (parent, round, semver) index (issue 770). Postgres names the constraint after it.
  semverIndex: 'lessonPlan_round_semver_idx',
  // An imported plan version is one an ARES upload made: only ingest gives a version a fingerprint.
  importedSql: 'release_fingerprint IS NOT NULL',
  olderLabel: 'Based on an older plan',
} as const

export const deckSeries = {
  parent: 'decks',
  versions: 'deck-versions',
  parentKey: 'deck',
  table: 'decks',
  versionsTable: 'deck_versions',
  parentColumn: 'deck_id',
  label: 'presentation',
  semverIndex: 'deck_round_semver_idx',
  // An imported presentation version: one an upload made. Since 2026-12-03 every import has a release
  // fingerprint, which only the import sets. Earlier imports have none, but each was the 1.0.0 that
  // started its presentation: no author and no source, and a person's save is never 1.0.0.
  // ⚑ NOT "no author" alone: deleting an account clears `author_id` on that person's versions, and
  // such a version must never be replaced or purged (review of #795, R2).
  importedSql:
    "(release_fingerprint IS NOT NULL OR (author_id IS NULL AND source_version_id IS NULL AND semver = '1.0.0'))",
  olderLabel: 'Based on an older presentation',
} as const

export type VersionSeries = typeof planSeries | typeof deckSeries

/** The Compare page of one lesson plan or presentation. */
export const comparePath = (series: Pick<VersionSeries, 'parent'>, parentId: number): string =>
  `/${series.parent === deckSeries.parent ? 'decks' : 'lessons'}/${parentId}/compare`

/** `planSeries.importedSql` for a version already read. Keep the two in step. */
export const isImportedPlanVersion = (version: { releaseFingerprint?: string | null }): boolean =>
  Boolean(version.releaseFingerprint)

/**
 * `deckSeries.importedSql` for a version already read (issue 772): the upload uses it to tell an
 * imported Official from a person's, and to count people's versions. Keep the two in step.
 */
export function isImportedDeckVersion(version: {
  releaseFingerprint?: string | null
  author?: unknown
  sourceVersion?: unknown
  semver?: string | null
}): boolean {
  if (version.releaseFingerprint) return true
  return version.author == null && version.sourceVersion == null && version.semver === '1.0.0'
}

/**
 * What a version list shows after the number (issue 770): "Replaced" for a replaced version (only a
 * Site administrator can see one), the series' "Based on an older …" for a version kept from an
 * earlier round, or null. `round` defaults to 1, as for every row before rounds existed.
 */
export function versionRoundNote(
  series: Pick<VersionSeries, 'olderLabel'>,
  version: { round?: number | null; replacedAt?: string | null },
  parentRound: number | null | undefined,
): string | null {
  if (version.replacedAt) return 'Replaced'
  if (parentRound != null && (version.round ?? 1) < parentRound) return series.olderLabel
  return null
}
