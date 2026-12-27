import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
} from 'payload'

import { isSiteAdmin, isStaffUser, isSubjectAdminForAny } from '@/access'
import { subjectAdminGrants } from '@/lib/adminWelcome'
import { isManualSiteStep, type SubjectGrant } from '@/lib/gettingStarted'
import { relId } from '@/lib/relId'
import { lockRows, lockUserForWelcomePreference, takeAdvisoryLock, txDb } from '@/lib/txDb'
import { sql } from '@payloadcms/db-postgres'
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
    if (!isStaffUser(req.user)) throw new APIError('Unauthorized', 401)

    const action = req.routeParams?.action
    const sitePanel = action === 'hide' || action === 'show' || action === 'mark-done'
    const siteOnly = sitePanel || action === 'read-site'

    if (siteOnly) {
      assertSiteAdmin(req)
    } else if (action === 'read-grant' || action === 'remind') {
      const caller = req.user as User
      if (!isSiteAdmin(caller) && !isSubjectAdminForAny(caller)) {
        throw new APIError('Forbidden', 403)
      }
    } else {
      throw new APIError('Checklist action not found.', 404)
    }

    const body =
      action === 'mark-done' || action === 'read-grant'
        ? await readJsonBody<
            { item?: unknown; grants?: Partial<SubjectGrant>[] } & Partial<SubjectGrant>
          >(req, MAX_CONTROL_BODY_BYTES)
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
        const column =
          action === 'hide' || action === 'show'
            ? 'getting_started_panel_hidden'
            : {
                download: 'getting_started_download',
                subjectAdmins: 'getting_started_subject_admins',
                discussions: 'getting_started_discussions',
              }[item as 'download' | 'subjectAdmins' | 'discussions']
        const db = await txDb(req, { requireTransaction: true })
        await db.execute(
          sql`UPDATE system_settings SET ${sql.identifier(column)} = ${action !== 'show'} WHERE getting_started_finished IS NOT TRUE`,
        )
      } else {
        const userId = Number(req.user.id)
        if (action === 'read-site' || action === 'remind') {
          await lockUserForWelcomePreference(req, userId)
        } else {
          await lockRows(req, 'users', [userId])
        }
        const caller = await refreshCaller(req)
        let data: Partial<User>
        if (action === 'read-site') {
          if (!isSiteAdmin(caller)) throw new APIError('Forbidden', 403)
          data = { siteWelcomeRead: true }
        } else if (action === 'remind') {
          if (!isSiteAdmin(caller) && !isSubjectAdminForAny(caller)) {
            throw new APIError('Forbidden', 403)
          }
          data = { adminWelcomeDeferredAt: new Date().toISOString() }
        } else {
          // Keep accepting acknowledgements from a tab opened before the grouped checklist.
          const requested = body?.grants ?? [body]
          const current = new Map(
            subjectAdminGrants(caller).map((grant) => [grant.subjectGradeId, grant]),
          )
          const grants = new Map<number, SubjectGrant>()
          if (!Array.isArray(requested) || !requested.length)
            throw new APIError('This administrator role has changed. Reload the page.', 404)
          for (const row of requested) {
            const subjectGradeId = relId(row?.subjectGradeId)
            const grant = subjectGradeId == null ? undefined : current.get(subjectGradeId)
            if (!grant || grant.grantedAt !== row?.grantedAt)
              throw new APIError('This administrator role has changed. Reload the page.', 404)
            grants.set(grant.subjectGradeId, grant)
          }

          const { adminGrantReads } = await req.payload.findByID({
            collection: 'users',
            id: caller.id,
            select: { adminGrantReads: true },
            depth: 0,
            req,
          })
          const reads = (adminGrantReads ?? []).filter((row) => !grants.has(row.subjectGradeId))
          data = { adminGrantReads: [...reads, ...grants.values()] }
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
