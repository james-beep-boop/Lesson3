import type { Payload } from 'payload'

import { adminScopeIds, editingAccessScopeIds, isSiteAdmin, isSubjectAdminForAny } from '@/access'
import type { User } from '@/payload-types'

/** One subject-grade the editing-access tour names (issue 634). */
export interface EditingTourGrant {
  id: number
  subject: string
  grade: number
}

/**
 * The subject-grades the automatic editing-access tour may name: the user's editing-access grants,
 * and none at all for an administrator, who keeps the administrator welcome instead (issue 634).
 */
export const editingTourScopeIds = (user: User | null | undefined): number[] =>
  isSiteAdmin(user) || isSubjectAdminForAny(user) ? [] : editingAccessScopeIds(user)

/**
 * Whether the user can already edit somewhere: an administrator, or a Teacher with editing access. The
 * teacher tour's last step, "Want to adapt a lesson?", is left out for them (issue 642).
 */
export const canEditSomewhere = (user: User | null | undefined): boolean =>
  isSiteAdmin(user) || isSubjectAdminForAny(user) || editingAccessScopeIds(user).length > 0

/**
 * The subject-grades "Take the tour again" names: anywhere the user may edit by a grant, as an
 * administrator included. A Site administrator with no grant rows gets the teacher tour alone.
 */
export const replayTourScopeIds = (user: User | null | undefined): number[] => [
  ...new Set([...editingAccessScopeIds(user), ...adminScopeIds(user)]),
]

/**
 * Subject name and grade for each id, in the order given. A trusted server-side read
 * (`overrideAccess`), as in `lib/accessScopes.ts`: the ids are the user's own grants.
 */
export async function loadEditingTourGrants(
  payload: Payload,
  ids: number[],
): Promise<EditingTourGrant[]> {
  if (ids.length === 0) return []
  const { docs } = await payload.find({
    collection: 'subject-grades',
    where: { id: { in: ids } },
    depth: 1,
    limit: ids.length,
    overrideAccess: true,
  })
  const byId = new Map(
    docs.map((sg) => [
      sg.id,
      {
        id: sg.id,
        subject: typeof sg.subject === 'object' ? sg.subject.name : 'Subject',
        grade: sg.grade,
      },
    ]),
  )
  return ids.flatMap((id) => byId.get(id) ?? [])
}

/**
 * `loadEditingTourGrants`, best effort: a failed read logs and names no subject-grades, so the page
 * (the site shell or the Guide) still renders and the tour shows another time.
 */
export const loadEditingTourGrantsOrNone = (
  payload: Payload,
  ids: number[],
): Promise<EditingTourGrant[]> =>
  loadEditingTourGrants(payload, ids).catch((error) => {
    console.error('Could not read editing access for the tour', error)
    return []
  })
