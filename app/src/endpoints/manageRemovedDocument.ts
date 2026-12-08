import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
} from 'payload'

import { isSubjectAdminFor, toId } from '../access'
import { officialAttachmentLayout } from '../hooks/derivedDocumentAttachment'
import {
  attachedLessonNumber,
  lessonKeysAt,
  type DerivedDocument,
} from '../lib/derivedLessonEffects'
import { updateDerivedAttachments } from '../lib/derivedDocumentSave'
import { relId } from '../lib/relId'
import { lockRows } from '../lib/txDb'
import { json, readJsonBody, refreshCaller } from './respond'

export const manageRemovedDocumentEndpoint = (
  collection: DerivedDocument['collection'],
  method: 'post' | 'delete',
): Endpoint => ({
  path: '/:id/removed-lesson',
  method,
  handler: async (req) => {
    if (!req.user) throw new APIError('Sign in to manage this document.', 401)
    const id = relId(req.routeParams?.id)
    if (id === null) throw new APIError('Document not found.', 404)
    const read = { depth: 0, overrideAccess: true, disableErrors: true, req } as const
    const original = await req.payload.findByID({ collection, id, ...read })
    const planId = relId(original?.lessonPlan)
    if (planId === null) throw new APIError('Document not found.', 404)
    const body =
      method === 'post' ? await readJsonBody<{ lessonNumber?: unknown }>(req, 1024) : null
    const number =
      body && typeof body === 'object' && 'lessonNumber' in body ? relId(body.lessonNumber) : null

    const shouldCommit = await initTransaction(req)
    try {
      await lockRows(req, 'lesson_plans', [planId])
      const plan = await req.payload.findByID({ collection: 'lesson-plans', id: planId, ...read })
      if (!plan) throw new APIError('Document not found.', 404)
      const caller = await refreshCaller(req)
      if (!isSubjectAdminFor(caller, toId(plan.subjectGrade)))
        throw new APIError('Not allowed', 403)
      const doc = await req.payload.findByID({ collection, id, ...read })
      if (!doc) throw new APIError('Document not found.', 404)
      if (doc.lessonNumber != null || !doc.lessonKey)
        throw new APIError('This document is already attached.', 409)

      if (method === 'delete') {
        await req.payload.delete({ collection, id, req, overrideAccess: true })
      } else {
        const official = await officialAttachmentLayout(req, planId)
        const index = official?.lessons?.findIndex((lesson) => lesson.number === number) ?? -1
        const key = official && lessonKeysAt(official, index)[0]
        if (number === null || !official || !key)
          throw new APIError('Choose a lesson from the current Official version.', 400)
        if ('substrandId' in doc) {
          if (doc.substrandId !== official.meta?.substrand_id?.trim()) {
            throw new APIError('The Official version has a different sub-strand ID.', 409)
          }
          const { docs: decks } = await req.payload.find({
            collection: 'decks',
            where: {
              subjectGrade: { equals: toId(plan.subjectGrade) },
              substrandId: { equals: doc.substrandId },
              lessonNumber: { exists: true },
            },
            pagination: false,
            ...read,
          })
          if (
            decks.some(
              (deck) =>
                deck.lessonNumber === number ||
                (relId(deck.lessonPlan) === planId &&
                  attachedLessonNumber(deck, official) === number),
            )
          ) {
            throw new APIError('That lesson already has a presentation.', 409)
          }
        }
        await updateDerivedAttachments(req, [
          { collection, id, lessonNumber: number, lessonKey: key },
        ])
      }
      if (shouldCommit) await commitTransaction(req)
      return json({ ok: true })
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  },
})
