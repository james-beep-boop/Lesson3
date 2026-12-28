/** The Most edited counts as a CSV file (issues 1295 and 1296), for ARES and Seavuria staff. */
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { csvText, lessonByKey, type CsvSchool } from './countedCsv'
import { deckOnPlanVersion, lessonKeysAt } from './derivedLessonEffects'
import { readPlanVersions, type PlanVersion } from './mostDiscussed'
import {
  EDITED_PLAN_PARTS,
  EDITED_SLIDES,
  readMostEdited,
  type EditedRow,
  type EditedView,
} from './mostEdited'
import { countedLessonKey } from './planChange'
import { pushTo } from './pushTo'
import { nairobiDay } from './termDates'
import { sqlIdList } from './txDb'

const MOST_EDITED_COLUMNS = [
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
  'release',
  'slide',
  'part',
  'different teachers',
  'edits',
  'mistake',
  'unclear',
  'too long',
  'idea',
  'newest edit',
] as const

/**
 * The lesson a lesson plan's row is about, as the page names it: with the number and title it had in the
 * newest version counted. A lesson removed there is named from the release, and one no longer in either
 * from any version that has it. A later release can have renumbered or renamed it, so that comes last.
 */
function changedLesson({ lesson, item, versions: counted }: EditedRow, versions: PlanVersion[]) {
  const key = lesson.key!
  const keysAt = (version: PlanVersion, index: number) => [
    countedLessonKey(version, index),
    ...lessonKeysAt(version, index),
  ]
  // An older version can know the lesson by another key than the one it has now.
  const keys = new Set([key])
  for (const version of versions)
    version.lessons?.forEach((_, index) => {
      const all = keysAt(version, index)
      if (all.includes(key)) all.forEach((other) => keys.add(other))
    })
  const place = ({ id }: PlanVersion) => [item.release, Math.max(...counted)].indexOf(id)
  const found = [...versions]
    .sort((a, b) => place(b) - place(a))
    .flatMap((version) =>
      (version.lessons ?? []).filter((_, index) =>
        keysAt(version, index).some((other) => keys.has(other)),
      ),
    )[0]
  return {
    number: lesson.number,
    title: found?.title?.trim(),
    id: key.startsWith('ares:') ? key.slice('ares:'.length) : null,
  }
}

/**
 * The lesson the changed part is in, or the one the presentation is attached to: an edit of a slide
 * records no other. A presentation from before lesson keys is attached by number, so it is the Official
 * version's lesson with that number, when the lesson page shows the presentation there
 * (`deckOnPlanVersion`). Otherwise the number could name another lesson.
 */
function lessonOf(row: EditedRow, versions: PlanVersion[]) {
  if (row.item.lesson != null) return changedLesson(row, versions)
  const { lesson } = row
  if (lesson.key != null) return lessonByKey(lesson.key, versions)
  const [official] = versions
  const shown =
    official &&
    deckOnPlanVersion(
      { lessonNumber: lesson.number, substrandId: lesson.substrandId ?? '' },
      official,
    )
  const found = shown && official.lessons?.find(({ number }) => number === shown.lessonNumber)
  return found && { number: found.number, title: found.title?.trim(), id: found.lessonId ?? null }
}

/** Every row of `view`, not one page: the slides, then the parts of lesson plans. */
export async function mostEditedCsv(
  payload: Payload,
  user: unknown,
  view: EditedView,
  school: CsvSchool,
): Promise<string> {
  const lists = await Promise.all(
    [EDITED_SLIDES, EDITED_PLAN_PARTS].map(async (section) => {
      const list = await readMostEdited(payload, user, section, view, { everyRow: true })
      if (!list) throw new Error('mostEditedCsv: the caller is not staff')
      return list.rows.map((row) => ({ ...row, ...section.csv(row.item.part) }))
    }),
  )
  const rows = lists.flat()
  const plans = [...new Set(rows.map(({ plan }) => plan.id))]
  const versions = plans.length
    ? await readPlanVersions(payload, sql`p."id" IN (${sqlIdList(plans)})`)
    : []
  const versionsOf = new Map<number, PlanVersion[]>()
  for (const version of versions) pushTo(versionsOf, version.plan, version)
  return csvText(
    MOST_EDITED_COLUMNS,
    rows.map((row) => {
      const lesson = lessonOf(row, versionsOf.get(row.plan.id) ?? [])
      return [
        school.name,
        school.code,
        row.level,
        row.subject,
        row.grade,
        row.plan.name,
        row.plan.unitId,
        lesson?.number ?? row.lesson.number,
        lesson?.title || null,
        lesson?.id ?? null,
        row.presentation,
        row.release,
        row.slide ?? null,
        row.part ?? null,
        row.teachers,
        row.edits,
        row.tags.mistake,
        row.tags.unclear,
        row.tags['too-long'],
        row.tags.idea,
        nairobiDay(new Date(row.newestAt)),
      ]
    }),
  )
}
