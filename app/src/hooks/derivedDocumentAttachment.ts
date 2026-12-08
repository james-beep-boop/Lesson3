import { APIError, type CollectionBeforeValidateHook, type PayloadRequest } from 'payload'

import {
  lessonAttachmentSelect,
  lessonKeysAt,
  type DocumentSnapshot,
} from '../lib/derivedLessonEffects'
import { relId } from '../lib/relId'
import { lockRows } from '../lib/txDb'

export async function officialAttachmentLayout(req: PayloadRequest, planId: number) {
  const plan = await req.payload.findByID({
    collection: 'lesson-plans',
    id: planId,
    depth: 0,
    select: { officialVersion: true },
    overrideAccess: true,
    req,
  })
  const id = relId(plan.officialVersion)
  return id === null
    ? null
    : req.payload.findByID({
        collection: 'lesson-bundle-versions',
        id,
        depth: 0,
        select: { ...lessonAttachmentSelect, meta: { substrand_id: true } },
        overrideAccess: true,
        req,
      })
}

export async function shouldTrackAttachment(
  req: PayloadRequest,
  planId: number,
  version: DocumentSnapshot,
  index: number,
) {
  if (version.lessons?.[index]?.lessonId || version.lessonKeys?.[index]) return true
  // The Official version may still be the base of a saved rearrangement. Give uploads to that
  // Official lesson a key too, so its number cannot put them on an unrelated lesson in the save.
  const { docs } = await req.payload.find({
    collection: 'lesson-bundle-versions',
    where: { lessonPlan: { equals: planId }, sourceVersionKey: { exists: true } },
    limit: 1,
    depth: 0,
    select: {},
    overrideAccess: true,
    req,
  })
  return docs.length > 0
}

export const bindDeckOnCreate: CollectionBeforeValidateHook = async ({ operation, data, req }) => {
  if (operation !== 'create' || !data) return data
  const number = Number(data.lessonNumber)
  if (!Number.isSafeInteger(number) || number < 1)
    throw new APIError('Choose a lesson for the presentation.', 400)
  if (data.lessonKey) return data
  const planId = relId(data.lessonPlan)
  if (planId === null) return data
  await lockRows(req, 'lesson_plans', [planId])
  const version = await officialAttachmentLayout(req, planId)
  const index = version?.lessons?.findIndex((lesson) => lesson.number === number) ?? -1
  if (
    version &&
    index >= 0 &&
    version.meta?.substrand_id?.trim() === data.substrandId &&
    (await shouldTrackAttachment(req, planId, version, index))
  ) {
    data.lessonKey = lessonKeysAt(version, index)[0]
  }
  return data
}
