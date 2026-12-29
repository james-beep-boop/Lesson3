import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import {
  discardStagedSetupZip,
  withSetupZip,
  type SetupZipUpload,
} from '../ingest/aresUpload/stagedZip'
import { staleUpload } from '../ingest/aresUpload/commit'
import { aresZipTooLarge, MAX_ARES_ZIP_BYTES } from '../ingest/aresUpload/limits'
import {
  activeOnlineDownload,
  checkOnline,
  onlineDownloadStatus,
  startOnlineDownload,
} from '../ingest/schoolSetup/onlineMaterials'
import { INSTALLED } from '../ingest/schoolSetup/plan'
import { signSetup } from '../ingest/aresUpload/tokens'
import { reviewTeachingMaterials } from '../ingest/schoolSetup/review'
import { SETUP_MATERIALS_TASK, setupZip, type SetupImport } from '../ingest/schoolSetup/run'
import { incomingSources } from '../ingest/schoolSetup/sources'
import { setupStatus } from '../ingest/schoolSetup/status'
import { takeAdvisoryLock } from '../lib/txDb'
import { reauthenticateUpload } from './reauthenticate'
import {
  assertSiteAdmin,
  hasJsonContentType,
  json,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
  reassertSiteAdmin,
} from './respond'

const noStore = { 'Cache-Control': 'no-store' }

const settingsFor = (req: PayloadRequest) =>
  req.payload.findGlobal({ slug: 'system-settings', depth: 0, req })

async function changeSetup<T>(req: PayloadRequest, action: () => Promise<T>) {
  if (!(await initTransaction(req))) throw new Error('School setup requires its own transaction')
  try {
    await takeAdvisoryLock(req, 'systemSettings')
    await reassertSiteAdmin(req)
    const result = await action()
    await commitTransaction(req)
    return result
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

const status: Endpoint = {
  path: '/setup',
  method: 'get',
  handler: async (req) => {
    assertSiteAdmin(req)
    return json(await setupStatus(req.payload, await settingsFor(req)), 200, noStore)
  },
}

type Body = {
  action?: unknown
  phone?: unknown
  selected?: unknown
  token?: unknown
  password?: unknown
  sha256?: unknown
}
const sourceId = /^(?:installed|[a-f0-9]{64}|[a-f0-9-]{36})$/
const downloadBusy = 'A download is already running. Wait for it to finish.'

const steps: Endpoint = {
  path: '/setup',
  method: 'post',
  handler: async (req) => {
    assertSiteAdmin(req)
    if (!hasJsonContentType(req.headers)) throw new APIError('Open school setup to continue.', 400)
    const body = await readJsonBody<Body>(req, MAX_CONTROL_BODY_BYTES)
    if (
      !body ||
      Object.keys(body).some(
        (key) => !['action', 'phone', 'selected', 'token', 'password', 'sha256'].includes(key),
      )
    )
      throw new APIError('Choose from the listed ZIPs.', 400)
    const { action, token, password } = body
    if (action === 'online-check') return json(await checkOnline(), 200, noStore)
    if (action === 'online-download' || action === 'online-download-status') {
      const { sha256 } = body
      if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))
        throw new APIError('Check online to choose a release.', 400)
      if (action === 'online-download-status')
        return json(onlineDownloadStatus(sha256), 200, noStore)
      const replyIfRunning = () => {
        const running = activeOnlineDownload()
        if (!running) return
        if (running.sha256 !== sha256) throw new APIError(downloadBusy, 409)
        return json(running.status, 202, noStore)
      }
      const running = replyIfRunning()
      if (running) return running
      const checked = await checkOnline()
      // No internet now is a normal answer (issue 897): the page shows the check, with the last
      // size and the phone link, as Check online does.
      if (checked.state !== 'available') return json(checked, 200, noStore)
      if (checked.release.sha256 !== sha256)
        throw new APIError('The online release has changed. Check online again.', 409)
      if (checked.release.size > MAX_ARES_ZIP_BYTES) throw new APIError(aresZipTooLarge, 413)
      return changeSetup(req, async () => {
        const running = replyIfRunning()
        if (running) return running
        const current = await setupStatus(req.payload, await settingsFor(req))
        if (current.state === 'importing')
          throw new APIError('The teaching materials are being imported.', 409)
        const started = startOnlineDownload(checked.release, (err) =>
          req.payload.logger.error({ err }, 'Could not download teaching materials'),
        )
        return json(started, 202, noStore)
      })
    }
    if (action === 'skip-materials' || action === 'finish' || action === 'skip') {
      const response = await changeSetup(req, async () => {
        const settings = await settingsFor(req)
        const data =
          action === 'skip-materials'
            ? { setupMaterialsSkipped: true }
            : { setupFinishedAt: new Date().toISOString() }
        if (action === 'skip-materials' && settings.setupMaterialsJobId) {
          const current = await setupStatus(req.payload, settings)
          if (current.state === 'importing')
            throw new APIError('The teaching materials are being imported.', 409)
        }
        await req.payload.updateGlobal({ slug: 'system-settings', data, req, overrideAccess: true })
        return json({}, 200, noStore)
      })
      await discardStagedSetupZip(Number(req.user!.id))
      return response
    }
    if (action !== 'preview' && action !== 'use') throw new APIError('Choose a setup step.', 400)
    const owner = Number(req.user!.id)
    const rawSelected = body.selected
    if (
      (rawSelected !== undefined &&
        (!Array.isArray(rawSelected) ||
          rawSelected.some((id) => typeof id !== 'string' || !sourceId.test(id)))) ||
      (body.phone !== undefined &&
        (typeof body.phone !== 'string' || !/^[a-f0-9-]{36}$/.test(body.phone)))
    )
      throw new APIError('Choose from the listed ZIPs.', 400)
    const selected = rawSelected as string[] | undefined
    const phoneId = typeof body.phone === 'string' ? body.phone : undefined

    async function review(phone?: SetupZipUpload) {
      const available = await incomingSources()
      const incomingIds = available.map(({ id }) => id)
      if (phone) available.push(phone.source)
      const ids = new Set([INSTALLED, ...available.map(({ id }) => id)])
      if (selected?.some((id) => !ids.has(id)))
        throw new APIError('Choose from the listed ZIPs.', 404)
      const checked = await reviewTeachingMaterials(req, available, selected)
      if (action === 'preview')
        return json({ ...checked.summary, token: checked.report.checkToken }, 200, noStore)
      if (token !== checked.report.checkToken || !selected?.length)
        throw new APIError(staleUpload, 409)
      if (checked.summary.requiresPassword) await reauthenticateUpload(req, password)
      const ticket = randomUUID()
      try {
        return await changeSetup(req, async () => {
          if (activeOnlineDownload()) throw new APIError(downloadBusy, 409)
          const incoming = await incomingSources()
          if (
            incoming.length !== incomingIds.length ||
            incoming.some(({ id }, i) => id !== incomingIds[i])
          )
            throw new APIError(staleUpload, 409)
          const settings = await settingsFor(req)
          const current = await setupStatus(req.payload, settings)
          if (current.state === 'importing' || current.state === 'preparing')
            throw new APIError('The teaching materials are already being prepared.', 409)
          if (phone) {
            await phone.source.keep(setupZip(ticket))
            phone.queue(ticket)
          }
          const selection: SetupImport = {
            owner,
            selected,
            ticket,
            review: checked.report.checkToken,
            sources: available.map(({ id }) => id),
            ...(phone
              ? {
                  phone: {
                    id: phone.source.id,
                    label: phone.source.label,
                    snapshot: phone.source.snapshot,
                  },
                }
              : {}),
          }
          const job = await req.payload.jobs.queue({
            task: SETUP_MATERIALS_TASK,
            input: { selection, signature: signSetup(req.payload, selection) },
            req,
          })
          await req.payload.updateGlobal({
            slug: 'system-settings',
            data: {
              setupMaterialsJobId: Number(job.id),
              setupMaterialsSkipped: false,
              setupPreparation: null,
            },
            req,
            overrideAccess: true,
          })
          return json({}, 202, noStore)
        })
      } catch (error) {
        if (phone) await rm(setupZip(ticket), { force: true })
        throw error
      }
    }
    return phoneId ? withSetupZip(owner, phoneId, review) : review()
  },
}

export const setupStepsEndpoints = [status, steps]
