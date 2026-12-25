import {
  count as countOf,
  filesPhrase,
  listPhrase,
  type ProblemGroup,
  type reviewGroups,
} from '@/ingest/aresUpload/reviewGroups'
import type { UploadRow } from '@/ingest/aresUpload/types'

export const labels: Record<UploadRow['status'], string> = {
  new: 'New',
  unchanged: 'Already here (no change)',
  replace: 'Updates the current copy',
  check: 'Needs your decision',
  unrecognised: 'Not a known file type',
  refused: "Can't be uploaded",
  waiting: 'Needs a newer version of this app',
  info: 'Read only (not kept)',
}

// How a folded group counts its rows, in this order: [key, plural, singular].
const countLabels = [
  ['new', 'new'],
  ['unchanged', 'already here (no change)'],
  ['older', 'older releases, skipped', 'older release, skipped'],
  ['info', 'read only (not kept)'],
] as const

const groupLabels = [
  ['lesson-plan', 'Lesson plans'],
  ['lesson-deck', 'Presentations'],
  ['teacher-aids', 'Teacher aids'],
  ['deck-art', 'Presentation pictures'],
  ['supporting-file', 'Supporting documents'],
] as const

// The singular and plural names the import receipt gives each kind, in groupLabels order.
const kindNouns: Record<string, [singular: string, plural: string]> = {
  'lesson-plan': ['lesson plan', 'lesson plans'],
  'lesson-deck': ['presentation', 'presentations'],
  'teacher-aids': ['teacher aid', 'teacher aids'],
  'deck-art': ['presentation picture', 'presentation pictures'],
  'supporting-file': ['supporting document', 'supporting documents'],
}

function groupKey(row: UploadRow) {
  const kind = row.status === 'refused' ? undefined : row.kind
  if (kind === 'deck-spec' || kind === 'presentation-ids' || kind === 'presentation-layout')
    return 'lesson-deck'
  if (kind === 'quick-check-list') return 'supporting-file'
  return kind ?? (row.status === 'info' ? 'supporting-file' : '')
}

// The receipt's summary counts the files the import confirmed, by kind.
export function importSummary(rows: UploadRow[]) {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const key = groupKey(row)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const parts = Object.entries(kindNouns).flatMap(([key, [singular, plural]]) => {
    const count = counts.get(key)
    return count ? [countOf(count, singular, plural)] : []
  })
  return `Imported ${listPhrase(parts) || '0 files'}.`
}

// A row that needs nothing from the reader folds into its kind's line under Everything else. Rows
// that carry a warning or need checking stay under Needs your attention.
export function needsNothing(row: UploadRow) {
  if (row.warnings?.length) return false
  return (
    !row.review &&
    !row.picker &&
    (row.status === 'new' || row.status === 'unchanged' || row.status === 'info')
  )
}

export function foldedGroups(rows: UploadRow[]) {
  const groups = new Map<string, UploadRow[]>(groupLabels.map(([kind]) => [kind, []]))
  const other: UploadRow[] = []
  for (const row of rows) (groups.get(groupKey(row)) ?? other).push(row)
  return [
    ...groupLabels.map(([key, heading]) => ({ heading, rows: groups.get(key)! })),
    { heading: 'Other files', rows: other },
  ]
    .filter(({ rows }) => rows.length)
    .map(({ heading, rows }) => {
      const counts = new Map<string, number>()
      for (const row of rows) {
        const key = row.olderRelease ? 'older' : row.status
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      const parts = countLabels.flatMap(([key, label, singular = label]) => {
        const count = counts.get(key)
        return count ? [countOf(count, singular, label)] : []
      })
      return { heading, rows, line: `${heading}: ${parts.join(', ')}` }
    })
}

/**
 * The ID files, said as the check they are: Mark's ID files only confirm that each presentation
 * goes with the right lesson plan. "Skipped" and "not kept" read as if the IDs had failed.
 */
export function idFilesLine(used: number, unused = 0) {
  const checked = used
    ? `Checked ${countOf(used, 'ID file', 'ID files')} against ${used === 1 ? 'its presentation' : 'their presentations'}.`
    : ''
  const notUsed = unused
    ? `${countOf(unused, 'ID file was', 'ID files were')} not used, because ${unused === 1 ? 'its presentation is' : 'their presentations are'} missing or couldn't be read.`
    : ''
  return [checked, notUsed, 'ID files are only used for this check and are not kept.']
    .filter(Boolean)
    .join(' ')
}

// " Their 3 pictures and 1 handout are not imported either." Empty without such files.
export function theirs(rows: UploadRow[], singular: string, plural: string) {
  return rows.length ? ` Their ${filesPhrase(rows)} ${rows.length === 1 ? singular : plural}` : ''
}

export const notImportedEither = ['is not imported either.', 'are not imported either.'] as const
export const notImportedPast = ['was not imported either.', 'were not imported either.'] as const

// On the receipt, a file that could have been added but was not says which choice or file kept it out.
export function skippedReason(
  row: UploadRow,
  imported: ReadonlySet<string>,
  fileName: (id: string) => string,
) {
  const missing = row.requires?.filter((id) => !imported.has(id)) ?? []
  if (missing.length)
    return `Not added, because it goes with ${missing.map(fileName).join(' and ')}, which ${missing.length === 1 ? 'was' : 'were'} not added.`
  if (row.status === 'replace')
    return row.retirement
      ? 'Not added, because the lesson retirement was not accepted.'
      : row.individual
        ? 'Not added, because it was not ticked to replace the current copy.'
        : 'Not added, because you chose to keep the copy already here.'
  return 'Not added.'
}

type WaitingGroup = NonNullable<ReturnType<typeof reviewGroups>['waiting']>

export const waitingHeading = (group: WaitingGroup) =>
  group.rows.length === 1
    ? '1 presentation is waiting for its lesson plan'
    : `${group.rows.length.toLocaleString('en')} presentations are waiting for their lesson plans`
export const places = (group: WaitingGroup) =>
  group.substrands.map(({ name, count }) => `${name} (${count})`).join(', ')
export const unreadableHeading = (group: ProblemGroup) =>
  countOf(group.rows.length, "presentation couldn't be read", "presentations couldn't be read")
export const unreadableNames = (group: ProblemGroup) =>
  group.rows.map(({ unreadable }) => unreadable).join('; ')
