import { basename, dirname } from 'node:path'
import type { PlanDestination } from './types'

export function normalTitle(title: string) {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function deckLesson(raw: Record<string, unknown>, plan: PlanDestination) {
  const titles = (raw.unit_map_titles as string[]).map(normalTitle)
  const own = normalTitle(raw.lesson_title_short as string)
  const index = titles.indexOf(own)
  if (
    !own ||
    index < 0 ||
    index !== titles.lastIndexOf(own) ||
    titles.length !== plan.lessons.length
  )
    return null
  const allMatch = titles.every(
    (title, position) =>
      title && ` ${normalTitle(plan.lessons[position].title)} `.includes(` ${title} `),
  )
  return allMatch ? plan.lessons[index].number : null
}

export function fileLesson(path: string) {
  const match = /^L(\d+)(?:\.(?:spec|aids))?\.json$/i.exec(basename(path))
  return match ? Number(match[1]) : null
}

export function hintsAgree(path: string, plan: PlanDestination, lesson: number) {
  const statedLesson = fileLesson(path)
  if (statedLesson !== null && statedLesson !== lesson) return false

  const folders = dirname(path)
    .split('/')
    .filter((part) => part !== '.')
  const expected = plan.outputDir.split(/[/\\]/).filter(Boolean)
  const gradeFolder = (part: string) => /^grade[ _-]?\d+$/i.test(part)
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

export function deckDestinations(
  raw: Record<string, unknown>,
  plans: PlanDestination[],
  lessonId?: string,
) {
  const matches = new Map<string, { plan: PlanDestination; lesson: number }>()
  for (const plan of plans) {
    if (!plan.substrandId) continue
    const index = lessonId ? (plan.lessonIds?.indexOf(lessonId) ?? -1) : -1
    const lesson = lessonId ? plan.lessons[index]?.number : deckLesson(raw, plan)
    if (lesson != null) {
      const key = `${plan.id}/${lesson}`
      if (!matches.has(key)) matches.set(key, { plan, lesson })
    }
  }
  return [...matches.values()]
}

export function aidReferences(json: Record<string, unknown>) {
  return (json.aids as { slide: string }[]).map(({ slide }) => normalTitle(slide)).filter(Boolean)
}

export function deckTitles(json: Record<string, unknown>) {
  return {
    own: normalTitle(json.lesson_title_short as string),
    slides: new Set((json.slides as { title: string }[]).map(({ title }) => normalTitle(title))),
  }
}

export function matchingAidSpec<
  T extends { titles: ReturnType<typeof deckTitles>; lesson: number | null },
>(references: string[], lesson: number | null, specs: T[]) {
  const byContent = specs.filter(
    ({ titles }) =>
      references.some((title) => title === titles.own) ||
      (references.length > 0 && references.every((title) => titles.slides.has(title))),
  )
  if (byContent.length === 1) return byContent[0]
  const byLesson = specs.filter((spec) => lesson !== null && lesson === spec.lesson)
  if (byLesson.length === 1) return byLesson[0]
}
