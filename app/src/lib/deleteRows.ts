/**
 * Manage → Lesson plans / Presentations → "Delete a plan / presentation (all versions)": one row per
 * plan or presentation, with the curriculum coordinates `DeletePlansPanel` groups them by.
 *
 * Issue 958: Manage built and sent every row (and read every Official version's sub-strand and strand
 * for them) while both panels were closed. The rows are now read when a panel is first opened
 * (`GET /api/manage/delete-rows`), or on the server when the page arrives with it open (`?open=`).
 * Site Administrators only, decided by the callers; reads keep the caller's access.
 *
 * Each read is depth 0 over distinct ids, projected to the fields the rows need — see the wave-2 ⚑
 * in `components/AdminDashboard/index.tsx` on why not `depth` (8 s for one row on a 43-plan corpus).
 */
import type { PayloadRequest } from 'payload'

import type { PlanRow } from '../components/AdminDashboard/DeletePlansPanel'
import type { User } from '../payload-types'
import { distinctIds, relId } from './relId'
import { lessonDisplayName } from './substrand'
import { planSeries, type VersionSeries } from './versionSeries'

/** Heading fallback when a subject-grade's Subject can't be resolved (can't-happen; fails visibly). */
const UNKNOWN_SUBJECT = 'Unknown subject'

export async function listDeleteRows(
  req: PayloadRequest,
  user: User,
  series: VersionSeries,
): Promise<PlanRow[]> {
  const read = { overrideAccess: false, user, req, depth: 0, pagination: false } as const
  const presentations = series.parent !== planSeries.parent
  // Presentations take their strand from their plan, so both kinds read the plans.
  const [{ docs: plans }, decks, { docs: subjects }] = await Promise.all([
    req.payload.find({
      ...read,
      collection: 'lesson-plans',
      sort: 'title',
      select: { title: true, subjectGrade: true, officialVersion: true },
    }),
    presentations
      ? req.payload
          .find({
            ...read,
            collection: 'decks',
            select: {
              title: true,
              lessonPlan: true,
              subjectGrade: true,
              lessonNumber: true,
              substrandId: true,
            },
          })
          .then(({ docs }) => docs)
      : [],
    req.payload.find({ ...read, collection: 'subjects', select: { name: true } }),
  ])
  const officialIds = distinctIds(plans.map((plan) => relId(plan.officialVersion)))
  const sgIds = distinctIds((presentations ? decks : plans).map((doc) => relId(doc.subjectGrade)))
  const [officials, grades] = await Promise.all([
    officialIds.length
      ? req.payload.find({
          ...read,
          collection: 'lesson-bundle-versions',
          where: { id: { in: officialIds } },
          // `substrand_id` + `unit.strand` are the panel's curriculum coordinates (its "1.1" and
          // its strand heading); `substrand_name` names a plan.
          select: { meta: { substrand_name: true, substrand_id: true }, unit: { strand: true } },
        })
      : null,
    sgIds.length
      ? req.payload.find({
          ...read,
          collection: 'subject-grades',
          where: { id: { in: sgIds } },
          select: { grade: true, subject: true },
        })
      : null,
  ])

  const subjectName = new Map(subjects.map((subject) => [subject.id, subject.name]))
  const sgById = new Map(
    (grades?.docs ?? []).map((sg) => [
      sg.id,
      {
        subjectName: subjectName.get(relId(sg.subject) ?? -1) || UNKNOWN_SUBJECT,
        grade: sg.grade ?? null,
      },
    ]),
  )
  const officialById = new Map((officials?.docs ?? []).map((version) => [version.id, version]))

  // The panel groups these with the SAME `groupLessons` the library catalogue uses, so a row carries
  // curriculum coordinates rather than a pre-formatted scope string. A plan with no Official version
  // (the "Set an Official version" case) has no coordinates — it lands in an "Other" strand sorted
  // last, and stays deletable, which is the whole point of listing it.
  const planRows: PlanRow[] = plans.map((plan) => {
    const official = officialById.get(relId(plan.officialVersion) ?? -1)
    const sg = sgById.get(relId(plan.subjectGrade) ?? -1)
    return {
      id: plan.id,
      substrandName: lessonDisplayName(official?.meta?.substrand_name, plan.title),
      substrandId: official?.meta?.substrand_id ?? '',
      strandName: official?.unit?.strand ?? null,
      subjectName: sg?.subjectName ?? UNKNOWN_SUBJECT,
      grade: sg?.grade ?? null,
    }
  })
  if (!presentations) return planRows

  const planRowsById = new Map(planRows.map((row) => [row.id, row]))
  return decks.map((deck) => {
    const sg = sgById.get(relId(deck.subjectGrade) ?? -1)
    return {
      id: deck.id,
      substrandName: `Lesson ${deck.lessonNumber} · ${deck.title}`,
      substrandId: deck.substrandId,
      strandName: planRowsById.get(relId(deck.lessonPlan) ?? -1)?.strandName ?? null,
      subjectName: sg?.subjectName ?? UNKNOWN_SUBJECT,
      grade: sg?.grade ?? null,
    }
  })
}
