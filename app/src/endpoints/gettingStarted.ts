import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
} from 'payload'

import { isSiteAdmin, subjectGradeIdsByRole } from '@/access'
import { subjectAdminGrants } from '@/lib/adminWelcome'
import { isManualSiteStep, type SubjectGrant } from '@/lib/gettingStarted'
import { relId } from '@/lib/relId'
import { lockRows, takeAdvisoryLock } from '@/lib/txDb'
import type { User } from '@/payload-types'

import {
  assertSiteAdmin,
  json,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
  reassertSiteAdmin,
  refreshCaller,
} from './respond'

export const gettingStartedEndpoint: Endpoint = {
  path: '/getting-started/:action',
  method: 'post',
  handler: async (req) => {
    if (!req.user) throw new APIError('Unauthorized', 401)

    const action = req.routeParams?.action
    const sitePanel = action === 'hide' || action === 'mark-done'
    const siteOnly = sitePanel || action === 'read-site'

    if (siteOnly) {
      assertSiteAdmin(req)
    } else if (action === 'read-grant' || action === 'remind') {
      const caller = req.user as User
      if (!isSiteAdmin(caller) && !subjectGradeIdsByRole(caller, ['subjectAdmin']).length) {
        throw new APIError('Forbidden', 403)
      }
    } else {
      throw new APIError('Checklist action not found.', 404)
    }

    const body =
      action === 'mark-done' || action === 'read-grant'
        ? await readJsonBody<{ item?: unknown } & Partial<SubjectGrant>>(
            req,
            MAX_CONTROL_BODY_BYTES,
          )
        : null
    const item = body?.item
    if (action === 'mark-done' && !isManualSiteStep(item)) {
      throw new APIError('Checklist item not found.', 404)
    }

    const shouldCommit = await initTransaction(req)
    try {
      if (sitePanel) {
        await takeAdvisoryLock(req, 'systemSettings')
        await reassertSiteAdmin(req)
        const { gettingStarted } = await req.payload.findGlobal({
          slug: 'system-settings',
          depth: 0,
          req,
        })
        const key = isManualSiteStep(item) ? item : 'panelHidden'
        if (!gettingStarted?.[key] && !gettingStarted?.finished) {
          await req.payload.updateGlobal({
            slug: 'system-settings',
            data: { gettingStarted: { ...gettingStarted, [key]: true } },
            depth: 0,
            overrideAccess: true,
            req,
          })
        }
      } else {
        await lockRows(req, 'users', [Number(req.user.id)])
        const caller = await refreshCaller(req)
        let data: Partial<User>
        if (action === 'read-site') {
          if (!isSiteAdmin(caller)) throw new APIError('Forbidden', 403)
          data = { siteWelcomeRead: true }
        } else if (action === 'remind') {
          if (!isSiteAdmin(caller) && !subjectGradeIdsByRole(caller, ['subjectAdmin']).length) {
            throw new APIError('Forbidden', 403)
          }
          data = { adminWelcomeDeferredAt: new Date().toISOString() }
        } else {
          const subjectGradeId = relId(body?.subjectGradeId)
          const grant = subjectAdminGrants(caller).find(
            (row) => row.subjectGradeId === subjectGradeId && row.grantedAt === body?.grantedAt,
          )
          if (!grant)
            throw new APIError('This administrator role has changed. Reload the page.', 404)

          const { adminGrantReads } = await req.payload.findByID({
            collection: 'users',
            id: caller.id,
            select: { adminGrantReads: true },
            depth: 0,
            req,
          })
          const reads = (adminGrantReads ?? []).filter(
            (row) => row.subjectGradeId !== subjectGradeId,
          )
          data = { adminGrantReads: [...reads, grant] }
        }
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
