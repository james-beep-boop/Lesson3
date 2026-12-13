/**
 * POST /api/lesson-plans/:id/request-editing (teacher-first T3, DECISIONS 2026-07-08 §6).
 *
 * Store a request and message the subject-grade administrator and Site Administrators.
 * A fresh request after a decision can send a new message. Repeated messages for a pending
 * request retain the existing daily throttle.
 */
import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import { json, refreshCaller } from './respond'
import { findOwnEditingRequests, storeEditingRequest } from '../lib/editingAccessRequests'
import { lockRows, takeAdvisoryLock } from '../lib/txDb'
import { isEditorFor, isStaffUser, toId } from '../access'
import { findReadablePlan } from '../lib/readBundle'
import { enforceSharedRateLimit } from '../lib/rateLimit'
import { subjectGradeLabel } from '../lib/substrand'
import type { User } from '../payload-types'

/**
 * The users to notify: every Site Admin + the subject-grade's Subject Admin (≤1 by invariant),
 * deduped, excluding the requester. Runs with overrideAccess (system lookup — the results are
 * never returned to the caller, only messaged). Both sets are naturally tiny; the grant-holder
 * query mirrors the demote scan's shape (userRoles.ts), filtered in-memory for the admin role
 * because two dot-path conditions can't be pinned to the SAME array element.
 */
async function resolveRecipients(
  req: PayloadRequest,
  sgId: number,
  requesterId: number | string,
): Promise<User[]> {
  const [siteAdmins, holders] = await Promise.all([
    req.payload.find({
      collection: 'users',
      where: { roles: { contains: 'siteAdmin' } },
      limit: 200,
      depth: 0,
      overrideAccess: true,
      req,
    }),
    req.payload.find({
      collection: 'users',
      where: { 'assignments.subjectGrade': { equals: sgId } },
      limit: 200,
      depth: 0,
      overrideAccess: true,
      req,
    }),
  ])
  const subjectAdmins = holders.docs.filter((u) =>
    (u.assignments ?? []).some(
      (a) => toId(a.subjectGrade as never) === sgId && a.role === 'subjectAdmin',
    ),
  )
  const byId = new Map<number | string, User>()
  for (const u of [...siteAdmins.docs, ...subjectAdmins]) {
    if (String(u.id) !== String(requesterId)) byId.set(u.id, u)
  }
  return [...byId.values()]
}

export const requestEditingEndpoint: Endpoint = {
  path: '/:id/request-editing',
  method: 'post',
  handler: async (req: PayloadRequest): Promise<Response> => {
    if (!isStaffUser(req.user)) throw new APIError('Unauthorized', 401)
    const shouldCommit = await initTransaction(req)
    try {
      await takeAdvisoryLock(req, 'adminCount')
      await lockRows(req, 'users', [Number(req.user.id)])
      const user = await refreshCaller(req)

      const id = req.routeParams?.id as string | undefined
      if (!id) throw new APIError('Missing lesson plan id', 400)
      const plan = await findReadablePlan(req.payload, { id, user, req })
      if (!plan) throw new APIError('Lesson plan not found', 404)

      const sgId = toId(plan.subjectGrade as never)
      if (sgId == null) throw new APIError('Lesson plan has no subject-grade', 409)
      if (isEditorFor(user, sgId)) {
        throw new APIError('You already have editing access for this subject.', 409)
      }

      const [previous] = await findOwnEditingRequests(req, user.id, [sgId])
      if (!previous || previous.status === 'pending') {
        const limited = await enforceSharedRateLimit(
          req,
          'editRequest',
          `${user.id}:${sgId}`,
          'You already requested editing access for this subject recently. An administrator will be in touch.',
        )
        if (limited) {
          if (shouldCommit) await commitTransaction(req)
          return limited
        }
      }

      const sg = await req.payload.findByID({
        collection: 'subject-grades',
        id: sgId,
        depth: 1,
        req,
      })
      const subjectName =
        typeof sg.subject === 'object' && sg.subject ? sg.subject.name : 'this subject'
      const scopeLabel = subjectGradeLabel(subjectName, sg.grade)
      const recipients = await resolveRecipients(req, sgId, user.id)
      if (recipients.length === 0) {
        throw new APIError('No administrator is available to receive the request.', 503)
      }

      await storeEditingRequest(req, user, sgId, previous)
      const body =
        `Please grant me editing access for ${scopeLabel}. ` +
        '(Sent from the lesson page. Review in Manage → Users → Pending approvals.)'
      for (const recipient of recipients) {
        await req.payload.create({
          collection: 'messages',
          data: { recipient: recipient.id, body, lessonPlan: plan.id } as never,
          depth: 0,
          overrideAccess: false,
          req,
        })
      }
      if (shouldCommit) await commitTransaction(req)
      return json({ sent: recipients.length })
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  },
}
