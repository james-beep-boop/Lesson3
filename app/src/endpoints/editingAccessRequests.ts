import {
  APIError,
  commitTransaction,
  createLocalReq,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import {
  isSiteAdmin,
  isStaffUser,
  isSubjectAdminFor,
  isSubjectAdminForAny,
  staffUser,
} from '../access'
import {
  availableTeachingGrades,
  findOwnEditingRequests,
  listPendingEditingAccess,
  requestScopeLabel,
  storeEditingRequest,
} from '../lib/editingAccessRequests'
import { MAX_MESSAGE_LENGTH } from '../lib/messageText'
import { relId } from '../lib/relId'
import { TEACHING_GRADES } from '../lib/teachingGrid'
import { lockRows, takeAdvisoryLock } from '../lib/txDb'
import type { EditingAccessRequest, User } from '../payload-types'
import { approveLockedAccounts } from './approveAccounts'
import { json, MAX_CONTROL_BODY_BYTES, readJsonBody, refreshCaller } from './respond'
import { changeUserAssignments } from './userAssignments'

function requestIds(value: unknown): number[] {
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'number' && relId(id) != null)) {
    throw new APIError('Choose valid requests or subject grades and try again.', 400)
  }
  return [...new Set<number>(value)]
}

function assertApprover(req: PayloadRequest) {
  if (!isStaffUser(req.user)) throw new APIError('Unauthorized', 401)
  const user = req.user as User
  if (!isSiteAdmin(user) && !isSubjectAdminForAny(user)) throw new APIError('Forbidden', 403)
  return user
}

async function inApprovalTransaction<T>(req: PayloadRequest, work: () => Promise<T>): Promise<T> {
  const shouldCommit = await initTransaction(req)
  try {
    await takeAdvisoryLock(req, 'adminCount')
    const result = await work()
    if (shouldCommit) await commitTransaction(req)
    return result
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

async function submit(req: PayloadRequest) {
  const userId = staffUser(req.user)?.id
  if (userId == null) throw new APIError('Unauthorized', 401)
  const body = await readJsonBody<{
    subjectGradeIds?: unknown
    skip?: unknown
    requester?: unknown
    userId?: unknown
  }>(req, MAX_CONTROL_BODY_BYTES)
  if (body?.requester !== undefined || body?.userId !== undefined) {
    throw new APIError('You can only send requests for your own account.', 403)
  }
  const ids = requestIds(body?.subjectGradeIds)
  if (body?.skip === true ? ids.length > 0 : ids.length === 0) {
    throw new APIError('Choose what you teach or select Skip.', 400)
  }
  return inApprovalTransaction(req, async () => {
    await lockRows(req, 'users', [Number(userId)])
    const user = await refreshCaller(req)
    if (ids.length) {
      await lockRows(req, 'subject_grades', ids)
      const { docs: grades } = await req.payload.find({
        collection: 'subject-grades',
        where: { id: { in: ids } },
        overrideAccess: false,
        depth: 0,
        pagination: false,
        req,
      })
      if (grades.length !== ids.length) throw new APIError('Subject grade not found.', 404)
      const available = await availableTeachingGrades(req)
      if (grades.some(({ grade }) => !TEACHING_GRADES.includes(grade) || !available.has(grade))) {
        throw new APIError(
          'That grade is unavailable. Choose from the grades shown on the page.',
          409,
        )
      }
      const existing = await findOwnEditingRequests(req, user.id, ids)
      const byGrade = new Map(existing.map((row) => [relId(row.subjectGrade), row]))
      for (const sg of grades) {
        await storeEditingRequest(req, user, sg.id, byGrade.get(sg.id))
      }
    }
    // A separate system field records Send or Skip across devices. The update joins this transaction.
    await req.payload.update({
      collection: 'users',
      id: user.id,
      data: { teachingGridCompleted: true },
      depth: 0,
      overrideAccess: true,
      req,
    })
    return json({ ok: true })
  })
}

async function notifyApproval(
  req: PayloadRequest,
  sender: number,
  recipient: number,
  labels: string[],
) {
  // System-written Messages keep the approving administrator as sender and join the grant
  // transaction. They use their own request so the administrator's daily chat cap cannot stop a batch.
  const messageReq = await createLocalReq(
    { req: { transactionID: req.transactionID } },
    req.payload,
  )
  const intro = 'You now have editing access for these subjects and grades:\n'
  let body = intro
  for (const label of labels) {
    const line = label.slice(0, MAX_MESSAGE_LENGTH - intro.length - 1) + '\n'
    if (body.length + line.length > MAX_MESSAGE_LENGTH) {
      await send(body)
      body = intro
    }
    body += line
  }
  await send(body)

  async function send(text: string) {
    await req.payload.create({
      collection: 'messages',
      data: { sender, recipient, body: text.trimEnd() },
      depth: 0,
      overrideAccess: true,
      req: messageReq,
    })
  }
}

async function decide(req: PayloadRequest) {
  const actor = assertApprover(req)
  const body = await readJsonBody<{ action?: unknown; requestIds?: unknown; accountIds?: unknown }>(
    req,
    256 * 1024,
  )
  const action = body?.action
  if (action !== 'approve' && action !== 'refuse') throw new APIError('Choose a decision.', 400)
  const ids = requestIds(body?.requestIds)
  const accountIds = requestIds(body?.accountIds === undefined ? [] : body.accountIds)
  if (!ids.length && !accountIds.length) throw new APIError('Choose at least one request.', 400)
  if (accountIds.length && !isSiteAdmin(actor)) throw new APIError('Forbidden', 403)
  if (action === 'refuse' && accountIds.length) {
    throw new APIError('Only editing access requests can be refused here.', 400)
  }
  return inApprovalTransaction(req, async () => {
    const requests = ids.length
      ? (
          await req.payload.find({
            collection: 'editing-access-requests',
            overrideAccess: true,
            where: { id: { in: ids } },
            sort: 'id',
            depth: 0,
            pagination: false,
            req,
          })
        ).docs
      : []
    const byTeacher = new Map<number, EditingAccessRequest[]>()
    for (const request of requests) {
      const id = relId(request.requester)
      if (id == null) throw new Error('Request has no teacher.')
      const group = byTeacher.get(id) ?? []
      group.push(request)
      byTeacher.set(id, group)
    }
    await lockRows(req, 'users', [actor.id, ...accountIds, ...byTeacher.keys()])
    const caller = await refreshCaller(req)
    assertApprover(req)
    if (accountIds.length && !isSiteAdmin(caller)) throw new APIError('Forbidden', 403)
    if (
      requests.some(
        (request) => !isSubjectAdminFor(caller, relId(request.subjectGrade) ?? undefined),
      )
    ) {
      throw new APIError('Forbidden', 403)
    }
    if (requests.length !== ids.length) throw new APIError('Editing access request not found.', 404)
    if (requests.some(({ status }) => status !== 'pending')) {
      throw new APIError('This list has changed. Review the pending requests and try again.', 409)
    }

    if (action === 'refuse') {
      for (const { id } of requests) {
        await req.payload.update({
          collection: 'editing-access-requests',
          id,
          data: { status: 'refused', decidedBy: caller.id, decidedAt: new Date().toISOString() },
          overrideAccess: true,
          depth: 0,
          req,
        })
      }
    } else {
      await approveLockedAccounts(req, accountIds)
      for (const [id, group] of byTeacher) {
        const target = await req.payload.findByID({ collection: 'users', id, depth: 0, req })
        const gradeIds = group.map((row) => Number(row.subjectGrade))
        const { docs: grades } = await req.payload.find({
          collection: 'subject-grades',
          where: { id: { in: gradeIds } },
          overrideAccess: false,
          depth: 1,
          pagination: false,
          req,
        })
        if (grades.length !== gradeIds.length) throw new APIError('Subject grade not found.', 404)
        await changeUserAssignments(req, target, 'assign', 'editor', gradeIds)
        await notifyApproval(req, caller.id, target.id, grades.map(requestScopeLabel))
      }
    }
    return json({ ok: true })
  })
}

export const editingAccessEndpoints: Endpoint[] = [
  { path: '/submit', method: 'post', handler: submit },
  {
    path: '/pending',
    method: 'get',
    handler: async (req) => {
      assertApprover(req)
      return json({ teachers: await listPendingEditingAccess(req) }, 200, {
        'Cache-Control': 'no-store',
      })
    },
  },
  { path: '/decide', method: 'post', handler: decide },
]
