import { randomUUID } from 'node:crypto'
import { APIError, type Endpoint, type Payload, type PayloadRequest } from 'payload'

import { ARES_UPLOAD_TASK } from '../ingest/aresUpload/backgroundJobs'
import { SETUP_MATERIALS_TASK } from '../ingest/schoolSetup/run'
import {
  backupDate,
  type BackupRecentResponse,
  isOffsiteJob,
  isRestoreJob,
  parseBackupJob,
  type BackupJobRequest,
  type MoveOldJobResult,
  type OffsiteJobResult,
  type RestoreJobResult,
  type StandardBackupJobRequest,
  teachingMaterialsBusyMessage,
} from '../lib/backupJobProtocol'
import {
  backupBrowserEnabled,
  backupJobSlot,
  runHostBackupJob,
  type HostBackupOutcome,
} from '../lib/backupJobs'
import { readRestoreControl } from '../lib/restoreControl'
import { readOffsiteBackupStatus } from '../lib/offsiteBackupStatus'
import { systemFlagsFor } from '../lib/systemFlags'
import { reauthenticate } from './reauthenticate'
import {
  assertSiteAdmin,
  hasJsonContentType,
  isSameOriginRequest,
  json,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
  reassertSiteAdmin,
  refreshCaller,
} from './respond'

const noStore = { 'Cache-Control': 'no-store' }
const busy = 'A backup job is already running'
// These answer within a minute, so the browser waits for them. The others run on after the request.
const quickJobs = new Set<BackupJobRequest['job']>([
  'list',
  'usb-list',
  'setup-start',
  'set-time',
  'sheet-shown',
])

function authorize(req: PayloadRequest) {
  if (!backupBrowserEnabled()) throw new APIError('Not found', 404)
  assertSiteAdmin(req)
}

function assertFromBackupsPage(req: PayloadRequest) {
  if (!isSameOriginRequest(req) || !hasJsonContentType(req.headers) || !req.body) {
    throw new APIError('Open Backups on the school server to run a job.', 400)
  }
}

async function readJob(req: PayloadRequest) {
  assertFromBackupsPage(req)

  // Bound a chunked request too. Do not hand JSON decoder errors containing body text to Payload.
  const reader = req.body!.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let raw = ''
  let bytes = 0
  let parsed: unknown
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 8192) {
        void reader.cancel().catch(() => {})
        throw new APIError('Backup request is too large.', 413)
      }
      raw += decoder.decode(value, { stream: true })
    }
    parsed = JSON.parse(raw + decoder.decode())
  } catch (error) {
    if (error instanceof APIError) throw error
    throw new APIError('Invalid backup job.', 400)
  } finally {
    reader.releaseLock()
  }
  const request = parseBackupJob(parsed)
  if (!request) throw new APIError('Invalid backup job.', 400)
  if (request.job === 'restore') {
    const utcDate = backupDate(request.id, 'utc')
    if (!utcDate || request.typed !== backupDate(request.id)) {
      throw new APIError('The date did not match. No data was changed.', 400)
    }
    // The host checks the date against the archive's UTC filename.
    return { ...request, typed: utcDate }
  }
  if (request.job === 'setup' && request.recovery === 'move') {
    const { signInPassword, ...setup } = request
    if (!signInPassword) throw new APIError('Enter your sign-in password to move old backups.', 400)
    await reauthenticate(req, signInPassword)
    return setup
  }
  return request
}

/** The recovery-sheet step only checks a password, so the browser waits for its answer too. */
const isSheetStep = (request: StandardBackupJobRequest) =>
  request.job === 'setup' && request.sheet === true

async function teachingMaterialsBusy(payload: Payload): Promise<boolean> {
  const { docs } = await payload.find({
    collection: 'payload-jobs',
    overrideAccess: true,
    depth: 0,
    limit: 1,
    pagination: false,
    select: { taskSlug: true },
    // Include queued imports, which can start before backup setup restarts the app.
    where: {
      taskSlug: { in: [SETUP_MATERIALS_TASK, ARES_UPLOAD_TASK] },
      completedAt: { exists: false },
      hasError: { not_equals: true },
    },
  })
  return docs.length > 0
}

type Lease = NonNullable<ReturnType<typeof backupJobSlot.acquire>>

// A connection can fail before the host can write a receipt. Keep that answer for the page that
// submitted the request. The host journal and receipts are authoritative after a restart.
let restoreReply: { id: string; result: RestoreJobResult } | undefined
let offsiteReply: { id: string; result: OffsiteJobResult } | undefined

async function finishJob(
  payload: Payload,
  id: number,
  request: StandardBackupJobRequest,
  lease: Lease,
) {
  try {
    const outcome = await runHostBackupJob(request, (phase) => {
      lease.state.progress = phase
    }).catch((): HostBackupOutcome => ({ result: 'unavailable', backups: [] }))
    if (isSheetStep(request) && outcome.result === 'busy') {
      // ⚑ Not a job to list: setup holds the host for a while after its result, to restart this app,
      // and its page repeats this step until then. "Already running" would be about its own setup.
      await payload.delete({ collection: 'backup-jobs', id, overrideAccess: true })
    } else {
      await payload.update({
        collection: 'backup-jobs',
        id,
        overrideAccess: true,
        data: { result: outcome.result },
      })
    }
    return outcome
  } finally {
    lease.release()
  }
}

async function recentRestore(active: typeof backupJobSlot.active) {
  const restore = await readRestoreControl()
  if (restore.receipt?.result !== 'incomplete') return restore
  if (active?.restoreId === restore.receipt.id) return { ...restore, running: true }

  // The socket service can outlive this app process. Before calling an incomplete receipt an
  // interruption, ask the host about its lock, then re-read in case it just finished the job.
  const status = await runHostBackupJob({ job: 'status' }, () => {}).catch(() => null)
  if (status?.result === 'busy') return { ...restore, running: true }
  const current = await readRestoreControl()
  if (current.receipt?.result !== 'incomplete') return current
  const statusUnavailable = status?.result !== 'status-ready'
  return {
    ...current,
    running: statusUnavailable || current.receipt.id !== restore.receipt.id,
    statusUnavailable,
  }
}

export const backupJobsEndpoints: Endpoint[] = [
  {
    path: '/backup-control/recent',
    method: 'get',
    async handler(req) {
      authorize(req)
      const active = backupJobSlot.active
      const [{ docs }, restore, offsite, materialsBusy] = await Promise.all([
        req.payload.find({
          collection: 'backup-jobs',
          overrideAccess: true,
          depth: 0,
          sort: ['-createdAt', '-id'],
          // Ten newest rows, no COUNT query (the page polls this every second while a job runs).
          pagination: false,
          limit: 10,
        }),
        recentRestore(active),
        systemFlagsFor(req).then(({ onlineSchool }) =>
          onlineSchool ? readOffsiteBackupStatus(req.payload) : undefined,
        ),
        teachingMaterialsBusy(req.payload),
      ])
      const answer: BackupRecentResponse = {
        jobs: docs,
        teachingMaterialsBusy: materialsBusy,
        active,
        restore,
        restoreReply,
        offsite,
        offsiteReply: offsite ? offsiteReply : undefined,
      }
      return json(answer, 200, noStore)
    },
  },
  {
    path: '/backup-control/run',
    method: 'post',
    async handler(req) {
      authorize(req)
      const request = await readJob(req)
      const lease = backupJobSlot.acquire()
      if (!lease) throw new APIError(busy, 409)
      let id: number
      try {
        const actor = await refreshCaller(req)
        assertSiteAdmin(req)
        if (isOffsiteJob(request) || ('id' in request && request.id.startsWith('offsite/'))) {
          if (!(await systemFlagsFor(req)).onlineSchool) {
            throw new APIError('Choose Online school to use off-site backups.', 403)
          }
        }
        if (isOffsiteJob(request)) {
          // The existing host service owns enrolment and the rclone login. The code stays
          // in this socket call, and only allowlisted results and numeric stats can return.
          const runId = randomUUID().replaceAll('-', '')
          lease.state.offsiteId = runId
          offsiteReply = undefined
          void runHostBackupJob(
            request,
            (phase) => {
              lease.state.progress = phase
            },
            (stats) => {
              lease.state.transfer = stats
            },
          )
            .then(({ result }) => {
              offsiteReply = { id: runId, result }
            })
            .catch(() => {
              offsiteReply = { id: runId, result: 'unavailable' }
            })
            .finally(lease.release)
          return json({ id: runId }, 202, noStore)
        }
        if (request.job === 'status') {
          const outcome = await runHostBackupJob(request, () => {})
            .catch(() => ({ result: 'unavailable' as const }))
            .finally(lease.release)
          return json({ result: outcome.result, restore: await readRestoreControl() }, 200, noStore)
        }
        if (isRestoreJob(request)) {
          const runId = randomUUID().replaceAll('-', '')
          lease.state.restoreId = runId
          restoreReply = undefined
          const actorHex = Buffer.from(actor.name || String(actor.id))
            .subarray(0, 512)
            .toString('hex')
          // The socket-activated host service outlives this process. Its durable receipt and
          // journal are outside the database being replaced.
          void runHostBackupJob({ ...request, runId, actorId: actor.id, actorHex }, () => {})
            .then(({ result }) => {
              restoreReply = { id: runId, result }
            })
            .catch(() => {
              restoreReply = { id: runId, result: 'unavailable' }
            })
            .finally(lease.release)
          return json({ id: runId }, 202, noStore)
        }
        // The sheet request uses the same host command and can also reach unfinished setup.
        if (request.job === 'setup' && (await teachingMaterialsBusy(req.payload))) {
          throw new APIError(teachingMaterialsBusyMessage, 409, { teachingMaterialsBusy: true })
        }
        const record = await req.payload.create({
          collection: 'backup-jobs',
          overrideAccess: true,
          data: {
            actor: actor.name,
            actorId: actor.id,
            job: request.job,
            result: 'incomplete',
          },
        })
        id = record.id
        lease.state.id = id
      } catch (error) {
        lease.release()
        throw error
      }
      // The backing socket and record outlive the browser request. A sleeping phone can read the
      // result when it comes back. Keep the password in this call only.
      const completion = finishJob(req.payload, id, request, lease)
      if (quickJobs.has(request.job) || isSheetStep(request)) {
        const outcome = await completion
        return json(outcome, outcome.result === 'busy' ? 409 : 200, noStore)
      }
      const { logger } = req.payload
      void completion.catch(() => logger.error('Could not record the backup job result.'))
      return json({ id }, 202, noStore)
    },
  },
  {
    // Its own endpoint because, unlike the jobs above, it asks for the caller's sign-in password. The
    // host decides whether the place still holds the backups that `refusal` names (`move_old` in
    // backup-db.sh); this only says who may ask and for which places.
    path: '/backup-control/move-old',
    method: 'post',
    async handler(req) {
      authorize(req)
      assertFromBackupsPage(req)
      const invalid = 'Reload the page, then enter your password.'
      const body = await readJsonBody<Record<string, unknown>>(
        req,
        MAX_CONTROL_BODY_BYTES,
        invalid,
        invalid,
      )
      const { place, refusal, password } = body ?? {}
      if (
        (place !== 'disk' && place !== 'usb') ||
        typeof refusal !== 'string' ||
        !/^[0-9a-f]{64}$/.test(refusal) ||
        typeof password !== 'string' ||
        !password ||
        Object.keys(body!).length !== 3
      ) {
        throw new APIError(invalid, 400)
      }
      await reauthenticate(req, password)
      const lease = backupJobSlot.acquire()
      if (!lease) throw new APIError(busy, 409)
      try {
        // The password check took time: the account may have lost its access meanwhile.
        await reassertSiteAdmin(req)
        const { result } = await runHostBackupJob(
          { job: 'move-old', place, refusal },
          () => {},
        ).catch((): { result: MoveOldJobResult } => ({ result: 'unavailable' }))
        // Not in backup-jobs: that list's job names are a database enum. The server log keeps who asked.
        req.payload.logger.info({ actorId: req.user?.id, place, result }, 'Move old backups aside')
        if (result === 'busy') throw new APIError(busy, 409)
        return json({ result }, 200, noStore)
      } finally {
        lease.release()
      }
    },
  },
]
