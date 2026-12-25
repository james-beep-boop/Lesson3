/**
 * POST /api/users/:id/tour-seen — record on the account that its user finished or skipped a welcome tour
 * (issue 730), so it counts on every browser and device, not only the one it was closed on.
 *
 * Body (JSON): `{ teacher?: true, subjectGradeIds?: number[] }` — the teacher tour, the editing-access
 * tour for those subject-grades, or both (a browser that remembers both from before issue 730 saves them
 * in one request).
 *
 * Only the signed-in user may write their own record: 401 signed out, 403 for any other `:id`, Site
 * Administrators included. The fields carry `update: () => false`, so the generic `PATCH` cannot set them
 * and this route writes with `overrideAccess: true` after that check. Subject-grades the caller holds no
 * editing access for are dropped, which keeps the list bounded by their grants. Repeats change nothing.
 */
import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
} from 'payload'

import { editingAccessScopeIds, isStaffUser } from '@/access'
import { lockRows } from '@/lib/txDb'
import type { User } from '@/payload-types'

import { json, MAX_CONTROL_BODY_BYTES, readJsonBody, refreshCaller } from './respond'

const isId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

export const tourSeenEndpoint: Endpoint = {
  path: '/:id/tour-seen',
  method: 'post',
  handler: async (req) => {
    if (!isStaffUser(req.user)) throw new APIError('Unauthorized', 401)
    if (String(req.routeParams?.id) !== String(req.user.id)) throw new APIError('Forbidden', 403)

    const body = await readJsonBody<{ teacher?: unknown; subjectGradeIds?: unknown }>(
      req,
      MAX_CONTROL_BODY_BYTES,
    )
    const teacher = body?.teacher
    const ids = body?.subjectGradeIds ?? []
    if (
      (teacher !== undefined && teacher !== true) ||
      !Array.isArray(ids) ||
      !ids.every(isId) ||
      (teacher !== true && ids.length === 0)
    ) {
      throw new APIError('Send { teacher: true } and/or { subjectGradeIds: [ids] }.', 400)
    }

    const shouldCommit = await initTransaction(req)
    try {
      await lockRows(req, 'users', [Number(req.user.id)])
      const caller = await refreshCaller(req)
      const stored = await req.payload.findByID({
        collection: 'users',
        id: caller.id,
        select: { tourSeenAt: true, editingToursSeen: true },
        depth: 0,
        req,
      })
      const seen = stored.editingToursSeen ?? []
      const granted = new Set(editingAccessScopeIds(caller))
      const added = [...new Set(ids)].filter(
        (id) => granted.has(id) && !seen.some((row) => row.subjectGradeId === id),
      )
      const data: Partial<User> = {}
      if (teacher && !stored.tourSeenAt) data.tourSeenAt = new Date().toISOString()
      if (added.length)
        data.editingToursSeen = [...seen, ...added.map((subjectGradeId) => ({ subjectGradeId }))]
      if (Object.keys(data).length) {
        await req.payload.update({
          collection: 'users',
          id: caller.id,
          data,
          depth: 0,
          overrideAccess: true,
          req,
        })
      }
      if (shouldCommit) await commitTransaction(req)
      return json({ ok: true })
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  },
}
