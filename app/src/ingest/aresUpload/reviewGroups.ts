/**
 * How the upload review and the import report group the checked files (issue 908): one question
 * for every changed lesson plan or presentation, one line for presentations waiting for their
 * lesson plans, one for presentations that couldn't be read, and files that only go with a
 * presentation counted with it instead of listed on their own. The page and the tests share it.
 */
import { pushTo } from '../../lib/pushTo'
import { changedTogether, selectedRows } from './selection'
import { shortFileName, type UploadRow } from './types'

/** Every ID file counts in the ID-file lines, wherever a warning would otherwise put it. */
const isIdFile = (row: UploadRow) => row.kind === 'presentation-ids' && row.status === 'info'

const isDeck = (row: UploadRow) => row.kind === 'lesson-deck' || row.kind === 'deck-spec'

// The names files are counted by, in the order a sentence lists them: [singular, plural].
const nouns: [test: (row: UploadRow) => boolean, singular: string, plural: string][] = [
  [(row) => row.kind === 'lesson-plan', 'lesson plan', 'lesson plans'],
  [isDeck, 'presentation', 'presentations'],
  [(row) => row.kind === 'deck-art', 'picture', 'pictures'],
  [(row) => row.kind === 'teacher-aids', 'handout', 'handouts'],
  [(row) => row.kind === 'presentation-ids', 'ID file', 'ID files'],
  [() => true, 'other file', 'other files'],
]

export const count = (n: number, singular: string, plural: string) =>
  `${n.toLocaleString('en')} ${n === 1 ? singular : plural}`

/** "a", "a and b", "a, b and c". */
export function listPhrase(parts: string[]) {
  if (parts.length < 2) return parts[0] ?? ''
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

/** "3 pictures and 1 handout". */
export function filesPhrase(rows: UploadRow[]) {
  const counts = nouns.map(() => 0)
  for (const row of rows) counts[nouns.findIndex(([test]) => test(row))]++
  return listPhrase(
    nouns.flatMap(([, singular, plural], i) =>
      counts[i] ? [count(counts[i], singular, plural)] : [],
    ),
  )
}

type ChangedGroup = {
  /** The changed lesson plans and presentations the question is about. */
  rows: UploadRow[]
  /** Files imported only with them: their pictures, handouts and the like. */
  followers: UploadRow[]
  /** "presentations", "lesson plans", "lesson plans and presentations", or "files". */
  noun: string
}

export type ProblemGroup = { rows: UploadRow[]; followers: UploadRow[] }

type ReviewGroups = {
  changed?: ChangedGroup
  /** Presentations whose lesson plan isn't here yet. */
  waiting?: ProblemGroup & { substrands: { name: string; count: number }[] }
  /** Presentations that couldn't be read, with their files and any picture nothing uses. */
  unreadable?: ProblemGroup
  /** Files that only go with a presentation listed on its own, by that presentation's ID. */
  following: Map<string, UploadRow[]>
  /** ID files that matched a presentation. */
  usedIds: UploadRow[]
  /** Build logs and unused ID files. */
  skipped: UploadRow[]
  /** Everything else, each listed or folded on its own merits. */
  others: UploadRow[]
}

function changedGroup(rows: UploadRow[]): ChangedGroup | undefined {
  const together = changedTogether(rows)
  if (!together.length) return undefined
  const ids = new Set(together.map(({ id }) => id))
  // A picture that replaces older copies alongside its changed presentation follows it.
  const leads = together.filter(
    (row) => row.kind === 'lesson-plan' || isDeck(row) || !row.requires?.some((id) => ids.has(id)),
  )
  const leadIds = new Set(leads.map(({ id }) => id))
  const choices = { destinations: {}, replace: [] }
  const updated = selectedRows(rows, { ...choices, replaceAll: true })
  const kept = selectedRows(rows, { ...choices, replaceAll: false })
  // One kind is named ("presentations"); plans with presentations share the one question.
  const kinds = new Set(leads.map((row) => nouns.findIndex(([test]) => test(row))))
  const [kind] = kinds
  const one = leads.length === 1
  return {
    rows: leads,
    followers: rows.filter(({ id }) => updated.has(id) && !kept.has(id) && !leadIds.has(id)),
    noun:
      kinds.size === 1 && kind !== nouns.length - 1
        ? nouns[kind][one ? 1 : 2]
        : kinds.size === 2 && kinds.has(0) && kinds.has(1)
          ? 'lesson plans and presentations'
          : one
            ? 'file'
            : 'files',
  }
}

export function reviewGroups(rows: UploadRow[]): ReviewGroups {
  const ids = new Set(rows.map(({ id }) => id))
  const changed = changedGroup(rows)
  const waiting = rows.filter((row) => row.waitingForPlan)
  const unreadable = rows.filter((row) => row.unreadable)
  const followersOf = (leads: UploadRow[]) => {
    const leadIds = new Set(leads.map(({ id }) => id))
    return rows.filter(({ follows }) => follows !== undefined && leadIds.has(follows))
  }
  const waitingFollowers = followersOf(waiting)
  const unreadableFollowers = followersOf(unreadable)
  if (unreadable.length) {
    // The background checker may process the spec and handout separately. Pair them once the
    // full report is available, using their upload set, folder and lesson number.
    const specs = new Map(unreadable.map((row) => [row.companionKey, row]))
    for (const row of rows) {
      if (row.kind === 'deck-art' && row.orphan) unreadableFollowers.push(row)
      const spec = row.kind === 'teacher-aids' && row.companionKey && specs.get(row.companionKey)
      if (spec)
        unreadableFollowers.push({
          ...row,
          detail: `Its presentation (${shortFileName(spec.file)}) couldn't be read.`,
        })
    }
  }
  const grouped = new Set(
    [
      ...(changed ? [...changed.rows, ...changed.followers] : []),
      ...waiting,
      ...waitingFollowers,
      ...unreadable,
      ...unreadableFollowers,
    ].map(({ id }) => id),
  )
  const following = new Map<string, UploadRow[]>()
  const usedIds: UploadRow[] = []
  const skipped: UploadRow[] = []
  const others: UploadRow[] = []
  for (const row of rows) {
    if (grouped.has(row.id)) continue
    if (row.follows !== undefined && ids.has(row.follows)) {
      pushTo(following, row.follows, row)
    } else if (row.skipped || (isIdFile(row) && row.idFile === 'unused')) skipped.push(row)
    else if (isIdFile(row)) usedIds.push(row)
    else others.push(row)
  }
  const substrands = new Map<string, number>()
  for (const { waitingForPlan } of waiting)
    substrands.set(waitingForPlan!, (substrands.get(waitingForPlan!) ?? 0) + 1)
  return {
    changed,
    ...(waiting.length
      ? {
          waiting: {
            rows: waiting,
            followers: waitingFollowers,
            substrands: [...substrands]
              .map(([name, count]) => ({ name, count }))
              .sort((a, b) => a.name.localeCompare(b.name)),
          },
        }
      : {}),
    ...(unreadable.length
      ? { unreadable: { rows: unreadable, followers: unreadableFollowers } }
      : {}),
    following,
    usedIds,
    skipped,
    others,
  }
}

/** How many files still depend on their names, quiz list or titles (issue 1215). */
export const placementCounts = (rows: Pick<UploadRow, 'placedBy'>[]) => ({
  byId: rows.filter(({ placedBy }) => placedBy === 'id').length,
  byName: rows.filter(({ placedBy }) => placedBy && placedBy !== 'id').length,
})

/** Empty when the upload placed no supporting document or presentation. */
export const placementLine = ({ byId, byName }: ReturnType<typeof placementCounts>) =>
  byId || byName
    ? `Placed by document or lesson ID: ${count(byId, 'file', 'files')}. Placed by file name, quiz list or title: ${count(byName, 'file', 'files')}.`
    : ''

/**
 * One line for each kind of ARES document that was left out because it is not stored here, with its
 * reason and its files: a release can have hundreds of them (issue 1215).
 */
export function notKeptLines(rows: UploadRow[]) {
  const files = new Map<string, string[]>()
  for (const { notKept, sentence, file } of rows)
    if (notKept) pushTo(files, sentence, shortFileName(file))
  return [...files].map(([sentence, names]) => {
    const rest = names.length - 3
    const shown = rest > 0 ? [...names.slice(0, 3), `${rest.toLocaleString('en')} more`] : names
    return `${sentence} ${count(names.length, 'file', 'files')}: ${listPhrase(shown)}.`
  })
}

/** "Skipped 771 build logs and 2 unused ID files." */
export function skippedPhrase(rows: UploadRow[], macFiles = 0) {
  const logs = rows.filter((row) => row.skipped === 'build-log').length
  const unusedIds = rows.filter((row) => isIdFile(row) && row.idFile === 'unused').length
  const usedIds = rows.filter((row) => isIdFile(row) && row.idFile !== 'unused').length
  const layouts = rows.filter(
    (row) => row.kind === 'presentation-layout' && row.status === 'info',
  ).length
  // A picture that several presentations share is kept once; its other copies are read only.
  const copies = rows.filter((row) => row.kind === 'deck-art' && row.status === 'info').length
  const other = rows.length - logs - unusedIds - usedIds - layouts - copies
  return `Skipped ${listPhrase([
    ...(logs ? [count(logs, 'build log', 'build logs')] : []),
    ...(unusedIds ? [count(unusedIds, 'unused ID file', 'unused ID files')] : []),
    ...(usedIds ? [count(usedIds, 'ID file', 'ID files')] : []),
    ...(layouts ? [count(layouts, 'layout file', 'layout files')] : []),
    ...(copies
      ? [count(copies, 'extra copy of a shared picture', 'extra copies of shared pictures')]
      : []),
    ...(other ? [count(other, 'other file', 'other files')] : []),
    ...(macFiles ? [count(macFiles, 'hidden Mac system file', 'hidden Mac system files')] : []),
  ])}.`
}
