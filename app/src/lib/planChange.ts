/**
 * Which parts of a lesson plan a saved version changed (issue 1296): the phases and other fields of each
 * lesson, and the parts of the plan itself. The save, the backfill of older versions and the save box
 * all use this, so they cannot disagree. No server imports: the save box runs it in the browser.
 */
import type { PayloadRequest } from 'payload'

import type { LessonBundleVersion } from '../payload-types'
import { lessonKeysAt, type DocumentSnapshot } from './derivedLessonEffects'
import { differs, findReleaseBase, readLinks, type VersionLink } from './savedChange'
import { isImportedPlanVersion, planSeries } from './versionSeries'

/** A lesson that is new or removed. Its phases are not named one by one. */
const WHOLE_LESSON = 'lesson'

/** The fields of a lesson that people edit, besides its phases, as the editor labels them. */
export const LESSON_PARTS = {
  title: 'Title',
  duration: 'Duration',
  slo: 'Specific learning outcomes',
  overview: 'Overview',
  teacherReflection: 'Teacher reflection',
  summaryTablePrompt: 'Lesson summary prompts',
} as const

const PLAN_PARTS = {
  unit: 'Unit',
  finalExplanation: 'Final explanation',
  summaryTable: 'Summary table',
} as const

const PART_NAMES: Readonly<Record<string, string>> = {
  ...LESSON_PARTS,
  ...PLAN_PARTS,
  [WHOLE_LESSON]: 'Whole lesson',
}

/** The name of a stored part. A phase is stored by its own name. */
export const planPartName = (part: string): string => PART_NAMES[part] ?? part

export interface ChangedPart {
  /** Null for a part of the plan itself. */
  lessonKey: string | null
  lessonNumber: number | null
  part: string
}

type Lesson = Partial<NonNullable<LessonBundleVersion['lessons']>[number]>
type PlanContent = Pick<DocumentSnapshot, 'lessonKeys'> &
  Partial<Pick<LessonBundleVersion, keyof typeof PLAN_PARTS>> & { lessons?: Lesson[] | null }

const keysOf = <T extends object>(names: T) => Object.keys(names) as (keyof T)[]

/** The save numbers the summary table's rows itself, so a number is not a change. */
const planPart = (plan: PlanContent, part: keyof typeof PLAN_PARTS): unknown =>
  part === 'summaryTable' && Array.isArray(plan.summaryTable?.lessons)
    ? {
        ...plan.summaryTable,
        lessons: plan.summaryTable.lessons.map((row) => ({ ...row, number: null })),
      }
    : plan[part]

/** An array of rows. A form writes a list without rows as 0. */
const rowsIn = <T>(rows: T[] | null | undefined): T[] => (Array.isArray(rows) ? rows : [])

/** The phases and fields of one lesson that differ. A phase can have several rows: they are one part. */
function changedInLesson(before: Lesson, after: Lesson): string[] {
  const old = rowsIn(before.framework)
  const now = rowsIn(after.framework)
  const phases = new Set([...now, ...old].flatMap(({ phase }) => phase || []))
  return [
    ...[...phases].filter((name) => {
      const inPhase = (row: (typeof now)[number]) => row.phase === name
      return differs(old.filter(inPhase), now.filter(inPhase))
    }),
    ...keysOf(LESSON_PARTS).filter((field) => differs(before[field], after[field])),
  ]
}

/**
 * What differs between a plan and the version it was saved from. `after` needs its `lessonKeys`
 * (`carriedLessonKeys`): a lesson is found by its permanent key, the one usage counts have, never by its
 * place. So moving a lesson changes no part of it.
 */
export function changedPlanParts(before: PlanContent, after: PlanContent): ChangedPart[] {
  const old = new Map<string, { lesson: Lesson; number: number }>()
  rowsIn(before.lessons).forEach((lesson, index) => {
    old.set(lessonKeysAt(before, index)[0]!, { lesson, number: index + 1 })
  })
  const changed: ChangedPart[] = []
  const add = (lessonKey: string | null, lessonNumber: number | null, parts: string[]) =>
    changed.push(...parts.map((part) => ({ lessonKey, lessonNumber, part })))

  rowsIn(after.lessons).forEach((lesson, index) => {
    const key = lessonKeysAt(after, index)[0]!
    const was = old.get(key)
    old.delete(key)
    add(key, index + 1, was ? changedInLesson(was.lesson, lesson) : [WHOLE_LESSON])
  })
  for (const [key, { number }] of old) add(key, number, [WHOLE_LESSON])
  add(
    null,
    null,
    keysOf(PLAN_PARTS).filter((part) => differs(planPart(before, part), planPart(after, part))),
  )
  return changed
}

/** "Lesson 3 · Explain Phase", "Lesson 4", "the final explanation": the save box's names. */
export const changedPartText = ({ lessonNumber, part }: ChangedPart): string => {
  if (lessonNumber == null) return `the ${planPartName(part).toLowerCase()}`
  return `Lesson ${lessonNumber}${part === WHOLE_LESSON ? '' : ` · ${planPartName(part)}`}`
}

type LinkedPlanVersion = VersionLink & PlanContent & Record<string, unknown>

/** The change fields of a lesson plan version (`fields/savedChange.ts`), except the reason. */
export async function planChange(
  source: LinkedPlanVersion,
  saved: PlanContent,
  read: (id: number) => Promise<VersionLink | null>,
  readSeries: () => Promise<VersionLink[]>,
): Promise<{ changedParts: ChangedPart[]; releaseBase: number }> {
  return {
    changedParts: changedPlanParts(source, saved),
    releaseBase: await findReleaseBase<VersionLink>(
      source,
      isImportedPlanVersion,
      read,
      readSeries,
    ),
  }
}

/** {@link planChange} for a save, reading older versions in the save's own transaction. */
export const recordPlanChange = (
  req: PayloadRequest,
  source: VersionLink & Record<string, unknown>,
  merged: Record<string, unknown>,
) =>
  planChange(
    source as LinkedPlanVersion,
    merged as PlanContent,
    ...readLinks(req, planSeries, source),
  )
