import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
} from 'payload'

import { isEditorFor, isSiteAdmin, staffUser } from '../access'
import { findOwnEditingRequests } from '../lib/editingAccessRequests'
import { relId } from '../lib/relId'
import { TEACHING_GRADES } from '../lib/teachingGrid'
import { lockRows } from '../lib/txDb'
import { json, MAX_CONTROL_BODY_BYTES, readJsonBody, refreshCaller } from './respond'

// The native Users update cannot own this field: Save and Skip both finish onboarding, and only
// Save replaces the list and returns the subjects that may be offered in the optional next step.
export const saveTeachingSubjectsEndpoint: Endpoint = {
  path: '/:id/teaches',
  method: 'post',
  handler: async (req) => {
    const actor = staffUser(req.user)
    if (!actor) throw new APIError('Unauthorized', 401)
    if (String(req.routeParams?.id) !== String(actor.id)) throw new APIError('Forbidden', 403)

    const body = await readJsonBody<{ subjectGradeIds?: unknown; skip?: unknown }>(
      req,
      MAX_CONTROL_BODY_BYTES,
    )
    const skip = body?.skip === true
    const values = skip ? [] : body?.subjectGradeIds
    if (
      (skip && body?.subjectGradeIds !== undefined) ||
      !Array.isArray(values) ||
      !values.every((id) => typeof id === 'number' && relId(id) != null)
    ) {
      throw new APIError('Choose valid subjects and grades and try again.', 400)
    }
    const ids = [...new Set<number>(values)]

    const shouldCommit = await initTransaction(req)
    try {
      await lockRows(req, 'users', [actor.id])
      if (ids.length) await lockRows(req, 'subject_grades', ids)
      const caller = await refreshCaller(req)
      if (isSiteAdmin(caller)) throw new APIError('Forbidden', 403)

      let canAsk: number[] = []
      if (ids.length) {
        const { docs: grades } = await req.payload.find({
          collection: 'subject-grades',
          where: { id: { in: ids } },
          depth: 0,
          pagination: false,
          overrideAccess: false,
          req,
        })
        if (grades.length !== ids.length) {
          throw new APIError(
            'A subject or grade was not found. Reload the page and try again.',
            400,
          )
        }
        const candidates = grades
          .filter(({ id, grade }) => TEACHING_GRADES.includes(grade) && !isEditorFor(caller, id))
          .map(({ id }) => id)
        if (candidates.length) {
          const requests = await findOwnEditingRequests(req, caller.id, candidates)
          const alreadyAsked = new Set(requests.map(({ subjectGrade }) => relId(subjectGrade)))
          canAsk = candidates.filter((id) => !alreadyAsked.has(id))
        }
      }

      await req.payload.update({
        collection: 'users',
        id: caller.id,
        data: { teachingGridCompleted: true, ...(skip ? {} : { teaches: ids }) },
        depth: 0,
        overrideAccess: true,
        req,
      })
      if (shouldCommit) await commitTransaction(req)
      return json({ canAsk }, 200, { 'Cache-Control': 'no-store' })
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  },
}
