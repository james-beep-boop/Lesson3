/**
 * The Most discussed counts as a CSV file (issue 1193), for ARES and Seavuria staff to combine across
 * schools. The columns and their order are fixed: files from several schools are put in one sheet.
 */
import type { Payload } from 'payload'
import { sql } from '@payloadcms/db-postgres'

import { csvCell } from './csvCell'
import { lessonKeysAt } from './derivedLessonEffects'
import {
  DISCUSSED_LEVELS,
  DISCUSSED_STATUSES,
  readMostDiscussed,
  readPlanVersions,
  type DiscussedRow,
  type DiscussedView,
  type PlanVersion,
} from './mostDiscussed'
import { PRODUCT_FILE_PREFIX } from './productName'
import { sqlIdList } from './txDb'
import { nairobiDay } from './termDates'

const MOST_DISCUSSED_COLUMNS = [
  'school name',
  'ARES school code',
  'level',
  'subject',
  'grade',
  'lesson plan',
  'unit ID',
  'lesson number',
  'lesson title',
  'lesson ID',
  'presentation',
  'version',
  'slide',
  'different teachers',
  'topics',
  'replies',
  'total comments',
  'newest post',
  'mistake',
  'unclear',
  'too long',
  'idea',
  'status',
] as const

interface RowLesson {
  number: number | null
  title: string | null
  id: string | null
}

/**
 * The lesson posts under `key` are about. Its number and title are from the first of the plan's versions
 * that has it (the Official first, then the newest), looked up by its ARES ID when it has one, because an
 * older version can know it by another key. No number or title when no version has it any more.
 */
function lessonByKey(
  key: string,
  versions: PlanVersion[],
): Partial<RowLesson> & { id: string | null } {
  const find = (wanted: string) => {
    for (const version of versions) {
      const lesson = version.lessons?.find((_, i) => lessonKeysAt(version, i).includes(wanted))
      if (lesson) return lesson
    }
  }
  const known = find(key)
  const id = known?.lessonId || (key.startsWith('ares:') ? key.slice('ares:'.length) : null)
  const lesson = (id && find(`ares:${id}`)) || known
  return { number: lesson?.number, title: lesson?.title?.trim(), id }
}

/**
 * The lesson a row is about.
 *
 * ⚑ FROM WHAT THE POSTS RECORDED, NEVER FROM THE PRESENTATION'S CURRENT LESSON. A presentation can be
 * attached to another lesson later, and feedback written before that would then be sent to ARES under
 * the wrong lesson ID. When the row's posts do not all name the same lesson, or one recorded none, the
 * lesson is left blank.
 */
function lessonOf(row: DiscussedRow, versions: PlanVersion[]): RowLesson {
  const none = { number: null, title: null, id: null }
  if (row.item.level === 'plan') return none
  const keys = row.item.level === 'lesson' ? [row.item.lessonKey] : row.lessonKeys
  const lessons = new Map<string, ReturnType<typeof lessonByKey>>()
  for (const key of keys) {
    if (key == null) return none
    const lesson = lessonByKey(key, versions)
    lessons.set(lesson.id ? `ares:${lesson.id}` : key, lesson)
  }
  const [lesson, ...others] = lessons.values()
  if (!lesson || others.length) return none
  return {
    number: lesson.number ?? row.lessonNumber,
    title: lesson.title || null,
    id: lesson.id,
  }
}

const labelIn = (options: readonly { value: string; label: string }[], value: string) =>
  options.find((option) => option.value === value)!.label

/** Every row of `view`, not one page. Null when {@link readMostDiscussed} refuses. */
export async function mostDiscussedCsv(
  payload: Payload,
  user: unknown,
  view: DiscussedView,
  school: { name: string | null; code: string | null },
): Promise<string | null> {
  const result = await readMostDiscussed(payload, user, view, { everyRow: true })
  if (!result) return null
  const { rows } = result
  const versions =
    view.level === 'plan' || rows.length === 0
      ? []
      : await readPlanVersions(
          payload,
          sql`p."id" IN (${sqlIdList([...new Set(rows.map(({ plan }) => plan.id))])})`,
        )
  const cells = rows.map((row) => {
    const lesson = lessonOf(
      row,
      versions.filter(({ plan }) => plan === row.plan.id),
    )
    return [
      school.name,
      school.code,
      labelIn(DISCUSSED_LEVELS, view.level),
      row.subject,
      row.grade,
      row.plan.name,
      row.plan.unitId,
      lesson.number,
      lesson.title,
      lesson.id,
      row.presentation,
      row.version,
      row.item.level === 'slide' ? row.item.slide : null,
      row.teachers,
      row.topics,
      row.replies,
      row.topics + row.replies,
      nairobiDay(new Date(row.newestAt)),
      row.tags.mistake,
      row.tags.unclear,
      row.tags['too-long'],
      row.tags.idea,
      labelIn(DISCUSSED_STATUSES, view.status),
    ]
  })
  return [
    ...[[...MOST_DISCUSSED_COLUMNS], ...cells].map((row) => row.map(csvCell).join(',')),
    '',
  ].join('\r\n')
}

/** `<prefix>-most-discussed-ARES-S0035-2026-12-23.csv`: the code, else the name in plain letters. */
export function mostDiscussedFilename(
  { name, code }: { name: string | null; code: string | null },
  now = new Date(),
): string {
  const plain = (name ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return `${PRODUCT_FILE_PREFIX}-most-discussed-${code ?? (plain || 'school')}-${nairobiDay(now)}.csv`
}
