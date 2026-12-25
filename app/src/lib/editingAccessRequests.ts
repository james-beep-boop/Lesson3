import { sql } from '@payloadcms/db-postgres'
import { APIError, type Payload, type PayloadRequest, type Where } from 'payload'

import {
  canUseAdminPanel,
  isEditorFor,
  isSiteAdmin,
  staffUser,
  subjectGradeIdsByRole,
} from '../access'
import type { EditingAccessRequest, SubjectGrade, User } from '../payload-types'
import { relId } from './relId'
import { subjectGradeLabel } from './substrand'
import { TEACHING_GRADES, type GridColumn, type GridRow, type PendingTeacher } from './teachingGrid'
import { rowsOf, txDb, type TxSource } from './txDb'

export const teachingGridDue = (user: User): boolean =>
  !user.teachingGridCompleted &&
  !isSiteAdmin(user) &&
  (user.firstSignInPending === false || !canUseAdminPanel(user))

async function teachingGradesWithPlans(source: TxSource) {
  const db = await txDb(source)
  const rows = rowsOf(
    await db.execute(sql`
    SELECT DISTINCT sg.id, sg.grade
    FROM subject_grades sg
    JOIN lesson_plans lp ON lp.subject_grade_id = sg.id
    WHERE sg.grade IN (10, 11, 12)
  `),
  )
  return rows.map(({ id, grade }) => ({ id: Number(id), grade: Number(grade) }))
}

export async function availableTeachingGrades(source: TxSource): Promise<Set<number>> {
  return new Set((await teachingGradesWithPlans(source)).map(({ grade }) => grade))
}

export async function loadTeachingGrid(
  payload: Payload,
): Promise<{ rows: GridRow[]; columns: GridColumn[] }> {
  const [{ docs: subjects }, { docs: grades }, withPlans] = await Promise.all([
    payload.find({ collection: 'subjects', depth: 0, pagination: false, sort: 'name' }),
    payload.find({
      collection: 'subject-grades',
      where: { grade: { in: TEACHING_GRADES } },
      depth: 0,
      pagination: false,
    }),
    teachingGradesWithPlans({ payload }),
  ])
  const subjectGradesWithPlans = new Set(withPlans.map(({ id }) => id))
  const availableGrades = new Set(withPlans.map(({ grade }) => grade))
  const bySubject = new Map<number, GridRow['cells']>()
  for (const sg of grades) {
    const subjectId = relId(sg.subject)
    if (subjectId == null) continue
    const cells = bySubject.get(subjectId) ?? {}
    if (subjectGradesWithPlans.has(sg.id)) cells[sg.grade] = { id: sg.id }
    bySubject.set(subjectId, cells)
  }
  return {
    // A subject with no Grade 10-12 subject-grade would be a row of dashes, so it is left out (#856).
    rows: subjects.flatMap(({ id, name }) => {
      const cells = bySubject.get(id)
      return cells ? [{ id, name, cells }] : []
    }),
    columns: TEACHING_GRADES.map((grade) => ({ grade, comingLater: !availableGrades.has(grade) })),
  }
}

/** Whether this user has a pending editing access request for one subject-grade (the lesson page's
 * "Editing access requested"). Only the user's own requests are read; a decided one does not count. */
export async function hasPendingEditingRequest(
  payload: Payload,
  user: User,
  subjectGradeId: number,
): Promise<boolean> {
  const { totalDocs } = await payload.count({
    collection: 'editing-access-requests',
    where: {
      requester: { equals: user.id },
      subjectGrade: { equals: subjectGradeId },
      status: { equals: 'pending' },
    },
  })
  return totalDocs > 0
}

/** The pending requests this user may decide: all for a Site Administrator, their own subject-grades
 * for a Subject-grade administrator, none (null) for anyone else. The queue and the Manage badge share it. */
export function pendingRequestsWhere(user: User | null): Where | null {
  if (isSiteAdmin(user)) return { status: { equals: 'pending' } }
  const scopes = subjectGradeIdsByRole(user, ['subjectAdmin'])
  if (!scopes.length) return null
  return { status: { equals: 'pending' }, subjectGrade: { in: scopes } }
}

/** These lookups return only the details used by the approval panel. Email stays Site-Admin-only. */
export async function listPendingEditingAccess(req: PayloadRequest): Promise<PendingTeacher[]> {
  const user = staffUser(req.user)
  const siteAdmin = isSiteAdmin(user)
  const where = pendingRequestsWhere(user)
  if (!where) return []

  const { docs } = await req.payload.find({
    collection: 'editing-access-requests',
    where,
    pagination: false,
    depth: 2,
    sort: ['createdAt', 'id'],
    req,
    overrideAccess: true,
  })
  const teachers = new Map<number, PendingTeacher>()
  for (const request of docs) {
    const { requester, subjectGrade } = request
    if (typeof requester !== 'object' || typeof subjectGrade !== 'object') {
      throw new Error('Editing access request is missing its teacher or subject grade.')
    }
    const { subject, grade, id: subjectGradeId } = subjectGrade
    if (typeof subject !== 'object')
      throw new Error('Editing access request is missing its subject.')
    const { id, name, email } = requester
    let teacher = teachers.get(id)
    if (!teacher) {
      teacher = { id, name, ...(siteAdmin ? { email } : {}), requests: [] }
      teachers.set(id, teacher)
    }
    teacher.requests.push({
      id: request.id,
      subjectGradeId,
      subjectId: subject.id,
      subject: subject.name,
      grade,
    })
  }
  return [...teachers.values()]
}

export async function findOwnEditingRequests(
  req: PayloadRequest,
  requester: number,
  ids: number[],
): Promise<EditingAccessRequest[]> {
  const { docs } = await req.payload.find({
    collection: 'editing-access-requests',
    where: { requester: { equals: requester }, subjectGrade: { in: ids } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
    req,
  })
  return docs
}

/** Caller holds the shared administrator lock. A new attempt gets a fresh id so a stale approval
 * can never decide a request made after the administrator opened the queue. */
export async function storeEditingRequest(
  req: PayloadRequest,
  user: User,
  subjectGradeId: number,
  previous?: EditingAccessRequest,
): Promise<void> {
  if (isEditorFor(user, subjectGradeId)) {
    throw new APIError('You already have editing access for that subject and grade.', 409)
  }
  if (previous?.status === 'pending') return
  if (previous) {
    await req.payload.delete({
      collection: 'editing-access-requests',
      id: previous.id,
      depth: 0,
      overrideAccess: true,
      req,
    })
  }
  await req.payload.create({
    collection: 'editing-access-requests',
    data: { requester: user.id, subjectGrade: subjectGradeId, status: 'pending' },
    depth: 0,
    overrideAccess: true,
    req,
  })
}

export function requestScopeLabel(sg: SubjectGrade): string {
  return typeof sg.subject === 'object'
    ? subjectGradeLabel(sg.subject.name, sg.grade)
    : (sg.displayName ?? `Grade ${sg.grade}`)
}
