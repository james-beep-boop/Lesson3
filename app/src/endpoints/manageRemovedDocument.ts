import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import { isSiteAdmin, isStaffUser, isSubjectAdminFor, isSubjectAdminForAny, toId } from '../access'
import { officialAttachmentLayout } from '../hooks/derivedDocumentAttachment'
import {
  attachedLessonNumber,
  attachmentNeedsRepair,
  attachmentSubstrandMatches,
  lessonKeysAt,
  type DerivedDocument,
  type DocumentSnapshot,
} from '../lib/derivedLessonEffects'
import { updateDerivedAttachments } from '../lib/derivedDocumentSave'
import { relId } from '../lib/relId'
import { isAresCopy, keepsOut } from '../lib/supportingDocumentPlace'
import { lockRows, takeAdvisoryLock } from '../lib/txDb'
import type { SupportingFile } from '../payload-types'
import { json, readJsonBody, refreshCaller } from './respond'

/**
 * The files to reattach to this lesson: an ARES document moves with its other format, because one
 * document has one place (issue 1215). Refuses a lesson where the next upload would find a conflict.
 */
async function formatsToReattach(
  req: PayloadRequest,
  file: SupportingFile,
  planId: number,
  official: DocumentSnapshot,
  number: number,
): Promise<number[]> {
  if (!isAresCopy(file)) return [file.id]
  const { documentId, kind } = file
  const { docs } = await req.payload.find({
    collection: 'supporting-files',
    where: { lessonPlan: { equals: planId }, kind: { equals: kind } },
    pagination: false,
    depth: 0,
    overrideAccess: true,
    req,
  })
  const formats = documentId ? docs.filter((doc) => doc.documentId === documentId) : [file]
  const attached = formats.find((doc) => !attachmentNeedsRepair(doc, official))
  const lesson = attached && attachedLessonNumber(attached, official)
  if (attached && lesson !== number)
    throw new APIError(
      `The other format of this document is attached to ${lesson == null ? 'another place' : `Lesson ${lesson}`}. Both must be in the same place.`,
      409,
    )
  const taken = docs.find(
    (doc) =>
      !formats.some(({ id }) => id === doc.id) &&
      attachedLessonNumber(doc, official) === number &&
      formats.some((format) => keepsOut(format, doc)),
  )
  if (taken)
    throw new APIError(
      `That lesson already has a document of this kind from ARES: “${taken.title}”. Choose another lesson, or delete one of the two.`,
      409,
    )
  return formats.filter((doc) => attachmentNeedsRepair(doc, official)).map(({ id }) => id)
}

export const manageRemovedDocumentEndpoint = (
  collection: DerivedDocument['collection'],
  method: 'post' | 'delete',
): Endpoint => ({
  path: '/:id/removed-lesson',
  method,
  handler: async (req) => {
    if (!isStaffUser(req.user)) throw new APIError('Sign in to manage this document.', 401)
    const deletesPresentation = method === 'delete' && collection === 'decks'
    if (deletesPresentation && !isSiteAdmin(req.user))
      throw new APIError('Only a Site administrator can delete a whole presentation.', 403)
    if (!isSiteAdmin(req.user) && !isSubjectAdminForAny(req.user))
      throw new APIError('Not allowed', 403)
    const planId = relId(req.query?.plan)
    if (planId === null) throw new APIError('Choose a lesson plan.', 400)
    const id = relId(req.routeParams?.id)
    if (id === null) throw new APIError('Document not found.', 404)
    const read = { depth: 0, overrideAccess: true, disableErrors: true, req } as const
    const body =
      method === 'post' ? await readJsonBody<{ lessonNumber?: unknown }>(req, 1024) : null
    const number =
      body && typeof body === 'object' && 'lessonNumber' in body ? relId(body.lessonNumber) : null

    const shouldCommit = await initTransaction(req)
    try {
      // Match native deletes so a role change cannot pass the check while this delete waits.
      if (method === 'delete') await takeAdvisoryLock(req, 'adminCount')
      // An upload that is placing documents by ID holds this lock while it checks and writes.
      else if (collection === 'supporting-files') await takeAdvisoryLock(req, 'aresPlanIdentity')
      await lockRows(req, 'lesson_plans', [planId])
      const plan = await req.payload.findByID({ collection: 'lesson-plans', id: planId, ...read })
      if (!plan) throw new APIError('Document not found.', 404)
      const caller = await refreshCaller(req)
      if (deletesPresentation && !isSiteAdmin(caller))
        throw new APIError('Only a Site administrator can delete a whole presentation.', 403)
      if (!isSubjectAdminFor(caller, toId(plan.subjectGrade)))
        throw new APIError('Not allowed', 403)
      const {
        docs: [doc],
      } = await req.payload.find({
        collection,
        where: { id: { equals: id }, lessonPlan: { equals: planId } },
        limit: 1,
        ...read,
      })
      if (!doc) throw new APIError('Document not found.', 404)
      const official = await officialAttachmentLayout(req, planId)
      if (!attachmentNeedsRepair(doc, official))
        throw new APIError('This document is already attached.', 409)

      if (method === 'delete') {
        await req.payload.delete({ collection, id, req, overrideAccess: true })
      } else {
        const index = official?.lessons?.findIndex((lesson) => lesson.number === number) ?? -1
        const key = official && lessonKeysAt(official, index)[0]
        if (number === null || !official || !key)
          throw new APIError('Choose a lesson from the current Official version.', 400)
        if ('substrandId' in doc) {
          if (!attachmentSubstrandMatches(doc, official)) {
            throw new APIError('The Official version has a different sub-strand ID.', 409)
          }
          const { docs: decks } = await req.payload.find({
            collection: 'decks',
            where: {
              or: [
                {
                  subjectGrade: { equals: toId(plan.subjectGrade) },
                  substrandId: { equals: doc.substrandId },
                },
                { lessonPlan: { equals: planId } },
              ],
              lessonNumber: { exists: true },
            },
            pagination: false,
            ...read,
          })
          if (
            decks.some(
              (deck) =>
                deck.id !== doc.id &&
                ((deck.substrandId === doc.substrandId && deck.lessonNumber === number) ||
                  (relId(deck.lessonPlan) === planId &&
                    attachedLessonNumber(deck, official) === number)),
            )
          ) {
            throw new APIError('That lesson already has a presentation.', 409)
          }
        }
        const ids =
          'substrandId' in doc ? [id] : await formatsToReattach(req, doc, planId, official, number)
        await updateDerivedAttachments(
          req,
          ids.map((id) => ({ collection, id, lessonNumber: number, lessonKey: key })),
        )
      }
      if (shouldCommit) await commitTransaction(req)
      return json({ ok: true })
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  },
})
