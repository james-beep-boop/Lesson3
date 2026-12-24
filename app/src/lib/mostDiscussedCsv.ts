/**
 * The Most discussed counts as a CSV file (issue 1193), for ARES and Seavuria staff to combine across
 * schools. The columns and their order are fixed: files from several schools are put in one sheet.
 */
import type { Payload } from 'payload'
import { sql } from '@payloadcms/db-postgres'

import { csvCell } from './csvCell'
import { deckOnPlanVersion, lessonKeysAt } from './derivedLessonEffects'
import {
  DISCUSSED_LEVELS,
  DISCUSSED_STATUSES,
  readMostDiscussed,
  readPlanVersions,
  type DiscussedRow,
  type DiscussedView,
  type PlanVersion,
} from './mostDiscussed'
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

/**
 * The lesson a row is about: its number, title and ARES ID, all from the first of the plan's versions
 * that has it (the Official first, then the newest). A lesson no version has any more keeps the number
 * its posts name, and the ARES ID in its key.
 */
function lessonOf(
  { item, deck, lessonNumber }: DiscussedRow,
  versions: PlanVersion[],
): { number: number | null; title: string | null; id: string | null } {
  if (item.level === 'plan') return { number: null, title: null, id: null }
  for (const version of versions) {
    const shown = deck && deckOnPlanVersion(deck, version)
    const lesson = version.lessons?.find((row, index) =>
      item.level === 'lesson'
        ? lessonKeysAt(version, index).includes(item.lessonKey)
        : shown != null && row.number === shown.lessonNumber,
    )
    if (lesson) {
      return {
        number: lesson.number ?? lessonNumber,
        title: lesson.title?.trim() || null,
        id: lesson.lessonId || null,
      }
    }
  }
  const key = item.level === 'lesson' ? item.lessonKey : deck?.lessonKey
  return {
    number: lessonNumber,
    title: null,
    id: key?.startsWith('ares:') ? key.slice('ares:'.length) : null,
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
      row.deck?.title ?? null,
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

/** `maandalio-most-discussed-ARES-S0035-2026-12-23.csv`: the code, else the name in plain letters. */
export function mostDiscussedFilename(
  { name, code }: { name: string | null; code: string | null },
  now = new Date(),
): string {
  const plain = (name ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return `maandalio-most-discussed-${code ?? (plain || 'school')}-${nairobiDay(now)}.csv`
}
