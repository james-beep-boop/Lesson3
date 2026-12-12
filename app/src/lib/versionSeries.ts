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
  // An imported presentation version has no author; every save by a person stamps one.
  importedSql: 'author_id IS NULL',
  olderLabel: 'Based on an older presentation',
} as const

export type VersionSeries = typeof planSeries | typeof deckSeries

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
