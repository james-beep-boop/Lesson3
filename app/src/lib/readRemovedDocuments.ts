import type { Payload, Where } from 'payload'

import { isSiteAdmin, subjectGradeIdsByRole } from '../access'
import type { RemovedDocument } from '../components/Manage/RemovedDocuments'
import type { User } from '../payload-types'
import {
  attachmentNeedsRepair,
  attachmentSubstrandMatches,
  lessonAttachmentSelect,
} from './derivedLessonEffects'
import { relId } from './relId'

/**
 * Manage's "Documents without a lesson": the presentations and supporting documents an administrator
 * must reattach to a lesson (or delete). `collection` reads one kind only, for the one panel that
 * shows it; without it, both.
 *
 * Issue 958: this reads every tracked document in scope, so Manage runs it only when the panel that
 * shows it is open (`GET /api/manage/removed-documents`, or on the server for `?open=`).
 * ⚑ `attachmentNeedsRepair` IS THE RULE, applied here to every tracked document. Do NOT pre-filter in
 * SQL on the stored `lessonKey`: a key also matches by derivation (the `ares:` prefix, a renumbered
 * lesson's carried key, the sub-strand match), so a stored-key filter misses repairs.
 */
export async function readRemovedDocuments(
  payload: Payload,
  user: User | null,
  collection?: RemovedDocument['collection'],
): Promise<RemovedDocument[]> {
  const all = isSiteAdmin(user)
  const grades = subjectGradeIdsByRole(user, ['subjectAdmin'])
  if (!all && !grades.length) return []
  const read = { depth: 0, pagination: false, overrideAccess: true } as const
  const tracked: Where = { lessonKey: { exists: true } }
  const none = { docs: [] }
  const [{ docs: decks }, { docs: files }] = await Promise.all([
    collection === 'supporting-files'
      ? none
      : payload.find({
          collection: 'decks',
          where: { ...tracked, ...(all ? {} : { subjectGrade: { in: grades } }) },
          select: {
            title: true,
            lessonPlan: true,
            substrandId: true,
            lessonNumber: true,
            lessonKey: true,
          },
          ...read,
        }),
    collection === 'decks'
      ? none
      : payload.find({
          collection: 'supporting-files',
          where: {
            ...tracked,
            kind: { not_equals: 'deck-art' },
            ...(all ? {} : { 'lessonPlan.subjectGrade': { in: grades } }),
          },
          select: { title: true, lessonPlan: true, lessonNumber: true, lessonKey: true },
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
  const plansById = new Map(plans.map((plan) => [plan.id, plan]))
  const ids = plans.flatMap((plan) => relId(plan.officialVersion) ?? [])
  const { docs: versions } = ids.length
    ? await payload.find({
        collection: 'lesson-bundle-versions',
        where: { id: { in: ids } },
        select: { ...lessonAttachmentSelect, meta: { substrand_id: true } },
        ...read,
      })
    : { docs: [] }
  const versionsById = new Map(versions.map((version) => [version.id, version]))
  return documents.flatMap((doc): RemovedDocument[] => {
    const plan = plansById.get(relId(doc.lessonPlan) ?? -1)
    if (!plan) return []
    const official = versionsById.get(relId(plan.officialVersion) ?? -1)
    if (!attachmentNeedsRepair(doc, official)) return []
    return [
      {
        id: doc.id,
        title: doc.title,
        collection: doc.collection,
        planId: plan.id,
        planTitle: plan.title,
        lessonRemoved: doc.lessonNumber == null,
        lessons: attachmentSubstrandMatches(doc, official)
          ? (official?.lessons ?? []).flatMap((lesson) =>
              lesson.number == null ? [] : [{ number: lesson.number, title: lesson.title ?? '' }],
            )
          : [],
      },
    ]
  })
}
