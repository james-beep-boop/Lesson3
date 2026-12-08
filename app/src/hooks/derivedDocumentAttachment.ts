import { APIError, type CollectionBeforeValidateHook, type PayloadRequest } from 'payload'

import { lessonAttachmentSelect, lessonKeysAt } from '../lib/derivedLessonEffects'
import { relId } from '../lib/relId'
import { lockRows } from '../lib/txDb'

export async function officialAttachmentLayout(
  req: Partial<PayloadRequest> & Pick<PayloadRequest, 'payload'>,
  planId: number,
) {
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

async function hasSavedVersion(req: PayloadRequest, planId: number) {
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

async function readUploadLayout(req: PayloadRequest, planId: number) {
  await lockRows(req, 'lesson_plans', [planId])
  const version = await officialAttachmentLayout(req, planId)
  const trackLegacy =
    version?.lessons?.some((lesson, i) => !lesson.lessonId && !version.lessonKeys?.[i]) &&
    (await hasSavedVersion(req, planId))
  return { version, trackLegacy }
}

const uploadLayouts = new WeakMap<
  PayloadRequest,
  { transaction: string | number; plans: Map<number, ReturnType<typeof readUploadLayout>> }
>()

/** Uploads finish writing plan versions before their attachments. The plan lock holds the layout
 * steady while all the files in this transaction are written. */
export async function attachmentAtUpload(req: PayloadRequest, planId: number, number: number) {
  const transaction = await req.transactionID
  let layout: ReturnType<typeof readUploadLayout>
  if (transaction == null) {
    layout = readUploadLayout(req, planId)
  } else {
    let batch = uploadLayouts.get(req)
    if (batch?.transaction !== transaction) {
      batch = { transaction, plans: new Map() }
      uploadLayouts.set(req, batch)
    }
    layout = batch.plans.get(planId) ?? readUploadLayout(req, planId)
    batch.plans.set(planId, layout)
  }
  const { version, trackLegacy } = await layout
  const index = version?.lessons?.findIndex((lesson) => lesson.number === number) ?? -1
  if (!version || index < 0) return null
  const track = trackLegacy || version.lessons?.[index]?.lessonId || version.lessonKeys?.[index]
  return { version, key: track ? lessonKeysAt(version, index)[0] : undefined }
}

export const bindDeckOnCreate: CollectionBeforeValidateHook = async ({ operation, data, req }) => {
  if (operation !== 'create' || !data) return data
  const number = Number(data.lessonNumber)
  if (!Number.isSafeInteger(number) || number < 1)
    throw new APIError('Choose a lesson for the presentation.', 400)
  if (data.lessonKey) return data
  const planId = relId(data.lessonPlan)
  if (planId === null) return data
  const attachment = await attachmentAtUpload(req, planId, number)
  if (attachment?.key && attachment.version.meta?.substrand_id?.trim() === data.substrandId) {
    data.lessonKey = attachment.key
  }
  return data
}
