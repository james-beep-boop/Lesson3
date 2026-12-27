import { canonicalJson } from './canonicalJson'
import { stripIds } from './stripIds'

export type LessonForDocuments = {
  id?: string | null
  lessonId?: string | null
  number?: number | null
  title?: string | null
  duration?: string | null
  drivingQuestion?: string | null
  slo?: { keyInquiry?: string | null } | null
  resourceLinks?: unknown
}

export type DocumentSnapshot = {
  lessons?: LessonForDocuments[] | null
  lessonKeys?: string[] | null
  unit?: { drivingQuestion?: string | null } | null
  meta?: { substrand_id?: string | null } | null
}

export type DerivedDocument = {
  id: number
  collection: 'decks' | 'supporting-files'
  title: string
  lessonNumber: number
  hasAids?: boolean
}

export type DerivedEffect = { reason: string; documents: DerivedDocument[] }

const titleOf = (lesson: LessonForDocuments) => lesson.title?.trim() ?? ''
const textOf = (value?: string | null) => value ?? ''

/** Correspondence by permanent ID, then the form's source row, then unambiguous legacy titles. */
export function matchLessons(before: LessonForDocuments[], after: LessonForDocuments[]) {
  const matches = new Map<number, number>()
  const used = new Set<number>()
  const matchUnique = (
    key: (lesson: LessonForDocuments) => string | null | undefined,
    compatible: (old: LessonForDocuments, next: LessonForDocuments) => boolean,
  ) => {
    before.forEach((old, i) => {
      const value = key(old)
      if (!value || matches.has(i) || before.filter((row) => key(row) === value).length !== 1)
        return
      const next = after.findIndex((row) => key(row) === value)
      if (
        next !== -1 &&
        !used.has(next) &&
        after.filter((row) => key(row) === value).length === 1 &&
        compatible(old, after[next])
      ) {
        matches.set(i, next)
        used.add(next)
      }
    })
  }
  const compatible = (old: LessonForDocuments, next: LessonForDocuments) =>
    !(old.lessonId && next.lessonId && old.lessonId !== next.lessonId)
  matchUnique(
    (lesson) => lesson.lessonId,
    () => true,
  )
  matchUnique((lesson) => lesson.id, compatible)
  matchUnique(titleOf, (old, next) => compatible(old, next) && !(old.id && next.id))

  // A plain legacy snapshot has no form row IDs. When all the other rows still match and the only
  // unmatched rows are at the same position, the title at that position was edited.
  if (before.length === after.length && matches.size === before.length - 1) {
    const i = before.findIndex((_, index) => !matches.has(index))
    if (!used.has(i) && !before[i].id && !after[i].id && compatible(before[i], after[i])) {
      matches.set(i, i)
    }
  }
  return matches
}

export function lessonStructureChanged(
  before: LessonForDocuments[],
  after: LessonForDocuments[],
  matches = matchLessons(before, after),
) {
  return (
    matches.size !== before.length ||
    matches.size !== after.length ||
    [...matches].some(([i, j]) => i !== j)
  )
}

export function localLessonKey(snapshot: DocumentSnapshot, index: number): string | undefined {
  const lesson = snapshot.lessons?.[index]
  if (!lesson) return
  // Older snapshots have independent Payload row IDs. The legacy attachment identity is its
  // original position and title. Once copied into a save the key travels with the source row.
  return snapshot.lessonKeys?.[index] || `legacy:${JSON.stringify([index + 1, titleOf(lesson)])}`
}

export const lessonKeysAt = (snapshot: DocumentSnapshot, index: number): string[] => {
  const lesson = snapshot.lessons?.[index]
  if (!lesson) return []
  const local = localLessonKey(snapshot, index)
  return [...(lesson.lessonId ? [`ares:${lesson.lessonId}`] : []), ...(local ? [local] : [])]
}

/** The local keys of `candidate`'s lessons, saved from `source`: '' for a lesson that is new in it. */
export function carriedLessonKeys(source: DocumentSnapshot, candidate: DocumentSnapshot): string[] {
  const after = candidate.lessons ?? []
  const keys = after.map(() => '')
  for (const [oldIndex, newIndex] of matchLessons(source.lessons ?? [], after)) {
    keys[newIndex] = localLessonKey(source, oldIndex) ?? ''
  }
  return keys
}

export const lessonAttachmentSelect = {
  lessons: { id: true, lessonId: true, number: true, title: true },
  lessonKeys: true,
} as const

/**
 * Spread into a `select` on lesson plan versions that needs neither group: Payload's Postgres adapter
 * still joins the arrays of an omitted group, and an empty selection skips them.
 */
export const noAssessment = { finalExplanation: {}, summaryTable: {} } as const

type Attachment = { lessonNumber?: number | null; lessonKey?: string | null }

/** A tracked attachment must find its lesson in the version being shown. */
export function attachedLessonNumber(
  { lessonKey, lessonNumber }: Attachment,
  snapshot: DocumentSnapshot,
): number | null {
  if (lessonNumber == null) return null
  if (!lessonKey) {
    return snapshot.lessons?.some((lesson) => lesson.number === lessonNumber) ? lessonNumber : null
  }
  const matches = (snapshot.lessons ?? []).filter((_, i) =>
    lessonKeysAt(snapshot, i).includes(lessonKey),
  )
  return matches.length === 1 ? (matches[0].number ?? null) : null
}

export function deckOnPlanVersion<T extends Attachment & { substrandId: string }>(
  deck: T,
  version: DocumentSnapshot,
): (T & { lessonNumber: number }) | null {
  if (!attachmentSubstrandMatches(deck, version)) return null
  const lessonNumber = attachedLessonNumber(deck, version)
  return lessonNumber === null ? null : { ...deck, lessonNumber }
}

/**
 * How many of a plan's presentations `version` shows: the catalogue's "· N presentations" (issue
 * 652). The same rule as the lesson page and the ZIP download, so the three never disagree.
 */
export const presentationsShown = (
  decks: readonly (Attachment & { substrandId: string })[] | undefined,
  version: DocumentSnapshot,
): number => (decks ?? []).filter((deck) => deckOnPlanVersion(deck, version)).length

export function attachmentSubstrandMatches(
  doc: Attachment & { substrandId?: string },
  snapshot?: DocumentSnapshot | null,
) {
  return (
    doc.substrandId === undefined ||
    doc.lessonKey?.startsWith('ares:') ||
    // A renumbered release explicitly carries forward the source lesson's attachment key.
    (doc.lessonKey != null && snapshot?.lessonKeys?.includes(doc.lessonKey)) ||
    doc.substrandId === snapshot?.meta?.substrand_id?.trim()
  )
}

/** A tracked document can require manual reattachment after an independent plan revision. */
export function attachmentNeedsRepair(
  doc: Attachment & { substrandId?: string },
  official?: DocumentSnapshot | null,
): boolean {
  if (!doc.lessonKey) return false
  if (doc.lessonNumber == null) return true
  if (!official) return false
  if (!attachmentSubstrandMatches(doc, official)) return true
  return attachedLessonNumber(doc, official) === null
}

export function derivedLessonEffects(
  old: DocumentSnapshot,
  next: DocumentSnapshot,
  index: DerivedDocument[],
): DerivedEffect[] {
  const before = old.lessons ?? []
  const after = next.lessons ?? []
  const matches = matchLessons(before, after)
  const effects: DerivedEffect[] = []
  const at = (i: number) => index.filter((doc) => doc.lessonNumber === i + 1)
  const presentations = index.filter((doc) => doc.collection === 'decks')
  const survivors = presentations.filter((doc) => matches.has(doc.lessonNumber - 1))
  const add = (reason: string, documents: DerivedDocument[]) => {
    if (documents.length) effects.push({ reason, documents })
  }

  if (lessonStructureChanged(before, after, matches)) {
    const matchedNew = new Set(matches.values())
    const added = after.flatMap((_, i) => (matchedNew.has(i) ? [] : [i + 1]))
    const change = added.length
      ? `${added.map((n) => `Lesson ${n}`).join(', ')} ${added.length === 1 ? 'was' : 'were'} added. `
      : ''
    add(`${change}The order or number of lessons in the unit map will change.`, survivors)
  }

  before.forEach((lesson, i) => {
    const label = `Lesson ${i + 1} · ${titleOf(lesson)}`
    const j = matches.get(i)
    if (j === undefined) {
      add(`${label} was removed. These documents will be hidden.`, at(i))
      return
    }
    if (j !== i) add(`${label} will move to Lesson ${j + 1}.`, at(i))
    const updated = after[j]
    if (titleOf(lesson) !== titleOf(updated)) {
      add(`${label} has a new title. The unit map shows the lesson titles.`, survivors)
    }
    const local = presentations.filter((doc) => doc.lessonNumber === i + 1)
    if (textOf(lesson.duration) !== textOf(updated.duration))
      add(`${label} has a new duration.`, local)
    if (
      textOf(lesson.drivingQuestion) !== textOf(updated.drivingQuestion) ||
      textOf(lesson.slo?.keyInquiry) !== textOf(updated.slo?.keyInquiry)
    )
      add(`${label} has a new driving question.`, local)
    if (
      canonicalJson(stripIds(lesson.resourceLinks)) !==
      canonicalJson(stripIds(updated.resourceLinks))
    )
      add(`${label} has changed resource links.`, local)
  })
  if (textOf(old.unit?.drivingQuestion) !== textOf(next.unit?.drivingQuestion)) {
    add('The unit has a new driving question.', survivors)
  }
  return effects
}

export function derivedDocumentLabel(doc: DerivedDocument): string {
  if (doc.collection === 'supporting-files') return doc.title
  return `Lesson ${doc.lessonNumber} presentation · ${doc.title}${doc.hasAids ? ' and its teacher aids' : ''}`
}
