/** The Most edited counts as a CSV file (issue 1295), for ARES and Seavuria staff. */
import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

import { csvText, lessonByKey, type CsvSchool } from './countedCsv'
import { readPlanVersions } from './mostDiscussed'
import { EDITED_SLIDES, readMostEdited, type EditedView } from './mostEdited'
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
  'different teachers',
  'edits',
  'mistake',
  'unclear',
  'too long',
  'idea',
  'newest edit',
] as const

/** Every row of `view`, not one page. */
export async function mostEditedCsv(
  payload: Payload,
  user: unknown,
  view: EditedView,
  school: CsvSchool,
): Promise<string> {
  const section = EDITED_SLIDES
  const result = await readMostEdited(payload, user, section, view, { everyRow: true })
  if (!result) throw new Error('mostEditedCsv: the caller is not staff')
  const { rows } = result
  const plans = [...new Set(rows.map(({ plan }) => plan.id))]
  const versions = plans.length
    ? await readPlanVersions(payload, sql`p."id" IN (${sqlIdList(plans)})`)
    : []
  return csvText(
    MOST_EDITED_COLUMNS,
    rows.map((row) => {
      // The presentation's own lesson: an edit records no other. Without its key, only its number.
      const lesson =
        row.lesson.key == null
          ? null
          : lessonByKey(
              row.lesson.key,
              versions.filter(({ plan }) => plan === row.plan.id),
            )
      return [
        school.name,
        school.code,
        section.part,
        row.subject,
        row.grade,
        row.plan.name,
        row.plan.unitId,
        lesson?.number ?? row.lesson.number,
        lesson?.title || null,
        lesson?.id ?? null,
        row.presentation,
        row.release,
        row.item.part,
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
