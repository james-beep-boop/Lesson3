import { basename, dirname } from 'node:path'
import type { officialAttachmentLayout } from '../../hooks/derivedDocumentAttachment'
import { lessonLabel, shortFileName, type PlanDestination, type UploadInput } from './types'

function normalTitle(title: string) {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function normalDeckTitles(raw: Record<string, unknown>) {
  const titles = (raw.unit_map_titles as string[]).map(normalTitle)
  const own = normalTitle(raw.lesson_title_short as string)
  const index = titles.indexOf(own)
  return own && index >= 0 && index === titles.lastIndexOf(own) ? { titles, index } : null
}

// A pass can reuse the same Official plan snapshots across units. A fresh read creates new
// lesson arrays, even when the plan ID is the same.
const planTitles = new WeakMap<PlanDestination['lessons'], string[]>()

function lessonWithTitles(
  deck: NonNullable<ReturnType<typeof normalDeckTitles>>,
  plan: PlanDestination,
) {
  let titles = planTitles.get(plan.lessons)
  if (!titles) {
    titles = plan.lessons.map(({ title }) => ` ${normalTitle(title)} `)
    planTitles.set(plan.lessons, titles)
  }
  const allMatch = deck.titles.every(
    (title, position) => title && titles[position].includes(` ${title} `),
  )
  return allMatch ? plan.lessons[deck.index].number : null
}

export function deckLesson(raw: Record<string, unknown>, plan: PlanDestination) {
  if ((raw.unit_map_titles as string[]).length !== plan.lessons.length) return null
  const deck = normalDeckTitles(raw)
  return deck && lessonWithTitles(deck, plan)
}

export function fileLesson(path: string) {
  const match = /^L(\d+)(?:\.(?:spec|aids|ids))?\.json$/i.exec(basename(path))
  return match ? Number(match[1]) : null
}

const gradeFolder = (part: string) => /^grade[ _-]?\d+$/i.test(part)
const words = (part: string) => part.replaceAll('_', ' ').trim()

/**
 * The sub-strand a file sits in, named from its folders as ARES writes them:
 * `Biology/SS1.1_Introduction_to_Biology/L01.spec.json` is "Biology 1.1 Introduction to Biology".
 * Without an `SS` folder it is the file's own folder.
 */
export function folderSubstrand(path: string) {
  const folders = dirname(path)
    .split('/')
    .filter((part) => part && part !== '.')
  const index = folders.map((part) => /^SS\d/i.test(part)).lastIndexOf(true)
  if (index < 0) return words(folders.at(-1) ?? '') || 'the top folder'
  const [, id, name] = /^SS(\d+(?:\.\d+)*)[ _-]*(.*)$/i.exec(folders[index])!
  const subject = folders
    .slice(0, index)
    .filter((part) => !gradeFolder(part))
    .pop()
  return [subject, id, name].flatMap((part) => (part ? [words(part)] : [])).join(' ')
}

/** "Biology 1.2 Cell Division, Lesson 9", or the file name when it names no lesson. */
export function presentationName(path: string) {
  const lesson = fileLesson(path)
  return lesson === null
    ? `${folderSubstrand(path)}, ${basename(path)}`
    : `${folderSubstrand(path)}, Lesson ${lesson}`
}

export function deckFileKey({ set, path }: { set: string; path: string }) {
  const lesson = fileLesson(path)
  return lesson === null ? undefined : JSON.stringify([set, dirname(path), lesson])
}

export function hintsAgree(path: string, plan: PlanDestination, lesson: number) {
  const statedLesson = fileLesson(path)
  if (statedLesson !== null && statedLesson !== lesson) return false
  return folderAgrees(path, plan)
}

function folderAgrees(path: string, plan: PlanDestination) {
  const folders = dirname(path)
    .split('/')
    .filter((part) => part !== '.')
  const expected = plan.outputDir.split(/[/\\]/).filter(Boolean)
  const gradeHint = folders.find(gradeFolder)
  if (gradeHint && Number(gradeHint.replace(/\D/g, '')) !== plan.grade) return false

  const strandIndex = folders.map((part) => /^SS\d/i.test(part)).lastIndexOf(true)
  if (strandIndex < 0)
    return (
      folders.length === 0 || normalTitle(folders[folders.length - 1]) === normalTitle(plan.subject)
    )
  const expectedIndex = expected.map((part) => /^SS\d/i.test(part)).lastIndexOf(true)
  if (expectedIndex >= 0) {
    if (normalTitle(expected[expectedIndex]) !== normalTitle(folders[strandIndex])) return false
    const subjectFolder = expected
      .slice(0, expectedIndex)
      .filter((part) => !gradeFolder(part))
      .pop()
    const providedSubject = folders
      .slice(0, strandIndex)
      .filter((part) => !gradeFolder(part))
      .pop()
    if (
      providedSubject &&
      subjectFolder &&
      normalTitle(providedSubject) !== normalTitle(subjectFolder)
    )
      return false
  } else {
    const id = /^SS(\d+(?:\.\d+)*)/i.exec(folders[strandIndex])?.[1]
    if (id !== plan.substrandId) return false
    if (strandIndex > 0 && normalTitle(folders[strandIndex - 1]) !== normalTitle(plan.subject))
      return false
  }
  return true
}

export function deckIdentityKnown(raw: Record<string, unknown>, plan: PlanDestination) {
  const { lessonId, unitId } = raw
  return (
    typeof lessonId === 'string' &&
    (plan.lessonIds?.includes(lessonId) ||
      (typeof unitId === 'string' && unitId === plan.unitId && plan.lessonIds?.some(Boolean)))
  )
}

export function deckDestinations(raw: Record<string, unknown>, plans: PlanDestination[]) {
  const matches = new Map<string, { plan: PlanDestination; lesson: number }>()
  const { lessonId, unitId } = raw
  let deck: ReturnType<typeof normalDeckTitles> | undefined
  // A known lesson or unit takes precedence over any title match against an older plan.
  const identified = plans.filter((plan) => deckIdentityKnown(raw, plan))
  for (const plan of identified.length ? identified : plans) {
    if (!plan.substrandId) continue
    let lesson: number | null | undefined
    if (identified.length && typeof lessonId === 'string') {
      if (unitId && plan.unitId !== unitId) continue
      lesson = plan.lessons[plan.lessonIds?.indexOf(lessonId) ?? -1]?.number
    } else if (!lessonId || !plan.lessonIds?.some(Boolean)) {
      if ((raw.unit_map_titles as string[]).length !== plan.lessons.length) continue
      if (deck === undefined) deck = normalDeckTitles(raw)
      lesson = deck && lessonWithTitles(deck, plan)
    }
    if (lesson != null) {
      const key = `${plan.id}/${lesson}`
      if (!matches.has(key)) matches.set(key, { plan, lesson })
    }
  }
  return [...matches.values()]
}

export function deckPlacementWarnings(
  path: string,
  raw: Record<string, unknown>,
  plan: PlanDestination,
  lesson: number,
) {
  const placed = `Placed by lesson ID on ${lessonLabel(plan, lesson)}.`
  const warnings = []
  const placedByLessonId =
    typeof raw.lessonId === 'string' && plan.lessonIds?.includes(raw.lessonId)
  if (!placedByLessonId && deckLesson(raw, plan) !== lesson)
    warnings.push(`The presentation and plan titles or lesson order differ. ${placed}`)
  const number = fileLesson(path)
  if (number !== null && number !== lesson)
    warnings.push(`The file name says Lesson ${number}. ${placed}`)
  return warnings
}

export function aidReferences(json: Record<string, unknown>) {
  return (json.aids as { slide?: unknown }[])
    .flatMap(({ slide }) => (typeof slide === 'string' ? [normalTitle(slide)] : []))
    .filter(Boolean)
}

export function deckTitles(json: Record<string, unknown>) {
  return {
    own: normalTitle(json.lesson_title_short as string),
    slides: new Set((json.slides as { title: string }[]).map(({ title }) => normalTitle(title))),
  }
}

export function matchingAidSpec<
  T extends {
    titles: ReturnType<typeof deckTitles>
    lesson: number | null
    lessonId?: unknown
    unitId?: unknown
  },
>(references: string[], lesson: number | null, specs: T[], ids: Record<string, unknown>) {
  const { lessonId, unitId } = ids
  const unitMatches = (spec: T) => !unitId || !spec.unitId || spec.unitId === unitId
  if (lessonId) {
    const byId = specs.filter((spec) => spec.lessonId === lessonId)
    if (byId.length) return byId.length === 1 && unitMatches(byId[0]) ? byId[0] : undefined
  }
  const fallback = specs.filter((spec) => (!lessonId || !spec.lessonId) && unitMatches(spec))
  const byContent = fallback.filter(
    ({ titles }) =>
      references.some((title) => title === titles.own) ||
      (references.length > 0 && references.every((title) => titles.slides.has(title))),
  )
  if (byContent.length === 1) return byContent[0]
  const byLesson = fallback.filter((spec) => lesson !== null && lesson === spec.lesson)
  if (byLesson.length === 1) return byLesson[0]
}

// Names the presentation, since the report keeps the order of the files in the upload.
export const presentationFirst = (presentation: UploadInput) =>
  `Decide on its presentation (${shortFileName(presentation.file)}) first.`

export type Match = { plan: PlanDestination; lesson: number; manual?: boolean; byId?: boolean }
export type LoadLayout = (planId: number) => ReturnType<typeof officialAttachmentLayout>

export function previousLessonNumber(
  { plan, lesson }: Match,
  official: Awaited<ReturnType<LoadLayout>>,
) {
  const id = plan.lessonIds?.[lesson - 1]
  if (plan.from && id && official?.lessons?.some((row) => row.lessonId))
    return official.lessons.find((row) => row.lessonId === id)?.number
  return plan.previousNumbers ? plan.previousNumbers[lesson] : lesson
}
