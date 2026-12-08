import type { Payload, Where } from 'payload'

import { isSiteAdmin, subjectGradeIdsByRole } from '../access'
import type { RemovedDocument } from '../components/Manage/RemovedDocuments'
import type { User } from '../payload-types'
import { relId } from './relId'

export async function readRemovedDocuments(payload: Payload, user: User | null) {
  const all = isSiteAdmin(user)
  const grades = subjectGradeIdsByRole(user, ['subjectAdmin'])
  if (!all && !grades.length) return []
  const read = { depth: 0, pagination: false, overrideAccess: true } as const
  const removed: Where = { lessonNumber: { exists: false }, lessonKey: { exists: true } }
  const [{ docs: decks }, { docs: files }] = await Promise.all([
    payload.find({
      collection: 'decks',
      where: { ...removed, ...(all ? {} : { subjectGrade: { in: grades } }) },
      select: { title: true, lessonPlan: true, substrandId: true },
      ...read,
    }),
    payload.find({
      collection: 'supporting-files',
      where: { ...removed, ...(all ? {} : { 'lessonPlan.subjectGrade': { in: grades } }) },
      select: { title: true, lessonPlan: true },
      ...read,
    }),
  ])
  const documents = [
    ...decks.map((deck) => ({ ...deck, collection: 'decks' as const })),
    ...files.map((file) => ({ ...file, collection: 'supporting-files' as const })),
  ]
  if (!documents.length) return []
  const { docs: plans } = await payload.find({
    collection: 'lesson-plans',
    where: { id: { in: documents.map((doc) => relId(doc.lessonPlan)) } },
    select: { title: true, officialVersion: true },
    ...read,
  })
  const ids = plans.flatMap((plan) => relId(plan.officialVersion) ?? [])
  const { docs: versions } = ids.length
    ? await payload.find({
        collection: 'lesson-bundle-versions',
        where: { id: { in: ids } },
        select: { lessons: { number: true, title: true }, meta: { substrand_id: true } },
        ...read,
      })
    : { docs: [] }
  return documents.flatMap((doc): RemovedDocument[] => {
    const plan = plans.find((plan) => plan.id === relId(doc.lessonPlan))
    if (!plan) return []
    const official = versions.find((version) => version.id === relId(plan.officialVersion))
    const sameSubstrand =
      !('substrandId' in doc) || doc.substrandId === official?.meta?.substrand_id?.trim()
    return [
      {
        id: doc.id,
        title: doc.title,
        collection: doc.collection,
        planTitle: plan.title,
        lessons: sameSubstrand
          ? (official?.lessons ?? []).flatMap((lesson) =>
              lesson.number == null ? [] : [{ number: lesson.number, title: lesson.title ?? '' }],
            )
          : [],
      },
    ]
  })
}
