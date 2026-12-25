import { sql } from '@payloadcms/db-postgres'
import type { CollectionAfterChangeHook, CollectionBeforeDeleteHook } from 'payload'

import { isSiteAdmin, subjectGradeIdsByRole } from '../access'
import { lockRows, sqlIdList, txDb } from '../lib/txDb'
import type { User } from '../payload-types'

/** Manual grants and bulk grants share this hook and close the matching requests in their
 * assignment transaction. Closing elsewhere would let a grant outlive a pending request. */
export const closeGrantedEditingRequests: CollectionAfterChangeHook<User> = async ({
  data,
  doc,
  previousDoc,
  operation,
  req,
}) => {
  if (operation !== 'update') return doc
  if (!data.roles && !data.assignments) return doc
  // Data has passed the write guards. The returned doc may omit these fields via select.
  const changed = { ...previousDoc, ...data } as User
  const becameSiteAdmin = isSiteAdmin(changed) && !isSiteAdmin(previousDoc)
  const before = new Set(subjectGradeIdsByRole(previousDoc, ['editor', 'subjectAdmin']))
  const granted = subjectGradeIdsByRole(changed, ['editor', 'subjectAdmin']).filter(
    (id) => !before.has(id),
  )
  if (!becameSiteAdmin && !granted.length) return doc

  const db = await txDb(req, { requireTransaction: true })
  const scope = becameSiteAdmin ? sql`` : sql`AND subject_grade_id IN (${sqlIdList(granted)})`
  await db.execute(sql`
    UPDATE editing_access_requests
       SET status = 'approved', decided_by_id = ${req.user?.id ?? null},
           decided_at = now(), updated_at = now()
     WHERE requester_id = ${doc.id} AND status = 'pending' ${scope}
  `)
  return doc
}

export const deleteUserEditingRequests: CollectionBeforeDeleteHook = async ({ id, req }) => {
  const db = await txDb(req, { requireTransaction: true })
  await db.execute(sql`DELETE FROM editing_access_requests WHERE requester_id = ${id}`)
}

export const deleteSubjectGradeEditingRequests: CollectionBeforeDeleteHook = async ({
  id,
  req,
}) => {
  // Stop inserts from taking a foreign key reference between the cleanup and the delete.
  await lockRows(req, 'subject_grades', [Number(id)])
  const db = await txDb(req, { requireTransaction: true })
  await db.execute(sql`DELETE FROM editing_access_requests WHERE subject_grade_id = ${id}`)
}
