import type { Endpoint } from 'payload'

import { isSiteAdmin } from '../access'
import { CLASSROOM_STAFF_PATH } from '../lib/classroomManager'
import { findDeletedStaff } from '../lib/deletedStaff'
import type { User } from '../payload-types'
import { classroomRead, NO_STORE, siteAdministratorRule } from './classroomAccess'
import { json } from './respond'

const staffFields = {
  uid: true,
  name: true,
  email: true,
  roles: true,
  _verified: true,
  signInDisabled: true,
} as const

function staffEntry(user: Pick<User, keyof typeof staffFields>) {
  if (!user.uid) throw new Error('Staff account has no uid')
  return {
    id: user.uid,
    name: user.name,
    email: user.email,
    siteAdministrator: isSiteAdmin(user),
    active: user._verified === true && user.signInDisabled !== true,
  }
}

// The Users collection exposes the native account shape. These reads project the v1 contract
// and resolve deleted names without exposing the internal attribution table. A Site Administrator
// or the school key may read them (`classroomAccess.ts`).
export const classroomStaffEndpoints: Endpoint[] = [
  {
    path: CLASSROOM_STAFF_PATH,
    method: 'get',
    handler: classroomRead(siteAdministratorRule, async (req) => {
      const { docs } = await req.payload.find({
        collection: 'users',
        depth: 0,
        pagination: false,
        sort: 'id',
        select: staffFields,
        req,
      })
      return json({ staff: docs.map(staffEntry) }, 200, NO_STORE)
    }),
  },
  {
    path: `${CLASSROOM_STAFF_PATH}/:id`,
    method: 'get',
    handler: classroomRead(siteAdministratorRule, async (req) => {
      const id = req.routeParams?.id
      if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) {
        return json({ error: 'not_found' }, 404, NO_STORE)
      }
      const {
        docs: [user],
      } = await req.payload.find({
        collection: 'users',
        depth: 0,
        limit: 1,
        pagination: false,
        where: { uid: { equals: id } },
        select: staffFields,
        req,
      })
      if (user) return json(staffEntry(user), 200, NO_STORE)

      const deleted = await findDeletedStaff(req, id)
      return deleted ? json(deleted, 200, NO_STORE) : json({ error: 'not_found' }, 404, NO_STORE)
    }),
  },
]
