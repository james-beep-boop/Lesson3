/**
 * Which parts of a lesson plan a saved version changed (issue 1296): the phases and other fields of each
 * lesson, and the parts of the plan itself. The save, the backfill of older versions and the save box
 * all use this, so they cannot disagree. No server imports: the save box runs it in the browser.
 */
import type { PayloadRequest } from 'payload'

import type { LessonBundleVersion } from '../payload-types'
import { carriedLessonKeys, localLessonKey, type DocumentSnapshot } from './derivedLessonEffects'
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
  Partial<Pick<LessonBundleVersion, keyof typeof PLAN_PARTS | 'changeLessonKeys'>> & {
    lessons?: Lesson[] | null
  }

const aresKey = ({ lessonId }: Pick<Lesson, 'lessonId'>) =>
  lessonId ? `ares:${lessonId}` : undefined

/** The key the changes of a version's lesson are counted under: its ARES ID, else the one carried here. */
export const countedLessonKey = (
  plan: DocumentSnapshot & Pick<PlanContent, 'changeLessonKeys'>,
  index: number,
): string =>
  aresKey(plan.lessons![index]!) || plan.changeLessonKeys?.[index] || localLessonKey(plan, index)!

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
 * What differs between a plan and the version it was saved from, and the key each of its lessons is
 * counted under. `after` needs its `lessonKeys` (`carriedLessonKeys`), '' for a lesson that is new in it.
 *
 * A lesson is found by its permanent key, never by its place, so moving a lesson changes no part of it.
 * Either of its keys will do: a version can be given its ARES IDs after another was saved from it.
 */
export function changedPlanParts(
  before: PlanContent,
  after: PlanContent,
): { changedParts: ChangedPart[]; changeLessonKeys: string[] } {
  const old = new Map<string, number>()
  const oldLessons = rowsIn(before.lessons)
  oldLessons.forEach((lesson, index) => {
    for (const key of [aresKey(lesson), localLessonKey(before, index)]) if (key) old.set(key, index)
  })
  const removed = new Set(oldLessons.keys())
  const changedParts: ChangedPart[] = []
  const add = (lessonKey: string | null, lessonNumber: number | null, parts: string[]) =>
    changedParts.push(...parts.map((part) => ({ lessonKey, lessonNumber, part })))

  const changeLessonKeys = rowsIn(after.lessons).map((lesson, index) => {
    const own = [aresKey(lesson), after.lessonKeys?.[index]].filter((key) => key != null)
    const was = own.map((key) => old.get(key)).find((at) => at !== undefined && removed.delete(at))
    const key =
      aresKey(lesson) ||
      (was === undefined ? localLessonKey(after, index)! : countedLessonKey(before, was))
    add(
      key,
      index + 1,
      was === undefined ? [WHOLE_LESSON] : changedInLesson(oldLessons[was]!, lesson),
    )
    return key
  })
  for (const index of removed) add(countedLessonKey(before, index), index + 1, [WHOLE_LESSON])
  add(
    null,
    null,
    keysOf(PLAN_PARTS).filter((part) => differs(planPart(before, part), planPart(after, part))),
  )
  return { changedParts, changeLessonKeys }
}

/** What saving `form` changes in `saved`, for the save box: compared as the server will compare it. */
export function changedInForm(saved: PlanContent, form: PlanContent): ChangedPart[] {
  // A row duplicated in the form still shows the ARES ID it was copied from. The save clears it
  // (`preserveStoredAresFields`), because only the original row can keep a permanent ID.
  const stored = new Map(rowsIn(saved.lessons).map(({ id, lessonId }) => [id, lessonId]))
  const lessons = rowsIn(form.lessons).map((lesson) => ({
    ...lesson,
    lessonId: stored.get(lesson.id),
  }))
  const plan = { ...form, lessons }
  const lessonKeys = carriedLessonKeys(saved, plan)
  return changedPlanParts(saved, { ...plan, lessonKeys }).changedParts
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
): Promise<ReturnType<typeof changedPlanParts> & { releaseBase: number }> {
  return {
    ...changedPlanParts(source, saved),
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
