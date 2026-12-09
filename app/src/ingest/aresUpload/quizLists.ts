import { isObject } from '../resourceLinks'
import type { PlanDestination } from './types'

type QuizUnit = {
  subject: string
  grade: number
  substrandId: string
  substrandName: string
}

type QuizLesson = { lessonId: string; number: number; title: string }

export type QuizList = QuizUnit & {
  file: string
  unitId: string
  filePrefix: string
  lessons: QuizLesson[]
}

const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim()
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

export function parseQuizList(file: string, raw?: Record<string, unknown>): QuizList | undefined {
  if (!raw || !(hasText(raw.quizSchemaVersion) || positiveInteger(raw.quizSchemaVersion))) return
  if (!isObject(raw.meta) || !Array.isArray(raw.lessons)) return
  const { unitId, subject, grade, substrandId, substrandName, filePrefix } = raw.meta
  if (
    !hasText(unitId) ||
    !hasText(subject) ||
    !positiveInteger(grade) ||
    !hasText(substrandId) ||
    !hasText(substrandName) ||
    !hasText(filePrefix)
  )
    return

  const lessons: QuizLesson[] = []
  for (const row of raw.lessons) {
    if (!isObject(row)) return
    const { lessonId, number, title } = row
    if (!hasText(lessonId) || !positiveInteger(number) || !hasText(title)) return
    lessons.push({ lessonId, number, title })
  }
  return { file, unitId, subject, grade, substrandId, substrandName, filePrefix, lessons }
}

// The ARES build uses this prefix for the PDF, PowerPoint, Word and HTML copies.
export function quizFilePrefix({ subject, grade, substrandId, substrandName }: QuizUnit) {
  const slug = (value: string) => value.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '')
  return `${slug(subject)}_G${grade}_SS${substrandId}_${slug(substrandName)}`
}

export const officialQuizFilePrefix = (plan: PlanDestination) =>
  quizFilePrefix({ ...plan, substrandName: plan.title })

export function indexQuizStems(lists: QuizList[]) {
  const matches = new Map<string, { list: QuizList; lesson: QuizLesson } | null>()
  for (const list of lists) {
    for (const prefix of new Set([quizFilePrefix(list), list.filePrefix])) {
      for (const lesson of list.lessons) {
        const stem = `${prefix}_L${lesson.number}`
        matches.set(stem, matches.has(stem) ? null : { list, lesson })
      }
    }
  }
  return matches
}
