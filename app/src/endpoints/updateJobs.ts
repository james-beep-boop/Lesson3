import { PRODUCT_NAME } from '../lib/productName'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { ARES_PART_BYTES } from '../ingest/aresUpload/limits'
import { appendStagedPart, stagedZipStatus, startStagedZip } from '../ingest/aresUpload/stagedZip'
import { ago, collectBackupStatus } from '../lib/backupStatus'
import { runHostUpdateJob, updateBrowserEnabled } from '../lib/updateJobs'
import { UPDATE_PHONE_DIR, updateId, updateVersion } from '../lib/updateProtocol'
import { reauthenticate } from './reauthenticate'
import {
  assertDeclaredBodyWithin,
  assertSiteAdmin,
  hasJsonContentType,
  refreshCaller,
} from './respond'
import { isSiteAdmin } from '../access'

const noStore = { 'Cache-Control': 'no-store' }
const alreadyRunning = 'An update job is already running.'
const unavailable = 'The update service is not available. Ask your technician to check it.'
/**
 * A lost connection is normal at a school, not a fault (issue 897): said plainly, never as a failure.
 * Exported for `tests/unit/updateOnlineCheck.spec.ts`.
 */
export const NO_INTERNET_TODAY =
  "Couldn't reach the internet today. You can still update from this phone, a USB key or the server image."

/**
 * When Check the internet last reached the internet: an empty file on the app's data volume, whose
 * time is the answer (the setup page keeps its last answer the same way, `onlineMaterials.ts`).
 */
const lastOnlineCheck = () =>
  join(process.env.ARTIFACT_CACHE_DIR ?? '/var/cache/lesson3', 'update', 'last-online-check')

/**
 * What Check the internet answers. No internet is a normal answer with that message, after "Last
 * checked 3 days ago." when an earlier check got through.
 */
export async function onlineCheckAnswer(reply: Awaited<ReturnType<typeof runHostUpdateJob>>) {
  const file = lastOnlineCheck()
  if (reply.result === 'network') {
    const checkedAt = (await stat(file).catch(() => undefined))?.mtime
    const message = checkedAt
      ? `Last checked ${ago(checkedAt.toISOString(), new Date())}. ${NO_INTERNET_TODAY}`
      : NO_INTERNET_TODAY
    return { candidates: [], message }
  }
  // Losing this note only loses the "Last checked" words next time, so the check still answers.
  await mkdir(dirname(file), { recursive: true })
    .then(() => writeFile(file, ''))
    .catch(() => {})
  return { candidates: reply.candidates, online: reply.online }
}

function authorize(req: PayloadRequest) {
  if (!updateBrowserEnabled()) throw new APIError('Not found', 404)
  assertSiteAdmin(req)
}

function sameOrigin(req: PayloadRequest) {
  const site = req.headers.get('sec-fetch-site')
  const origin = req.headers.get('origin')
  if (
    site
      ? site !== 'same-origin'
      : origin &&
        origin !== `${req.protocol}//${req.headers.get('host')}` &&
        origin !== req.payload.config.serverURL
  )
    throw new APIError(`Open Update ${PRODUCT_NAME} on the school server.`, 400)
}

async function readBody(req: PayloadRequest, limit: number) {
  const message = 'This update request is too large.'
  assertDeclaredBodyWithin(req, limit, message)
  if (!req.body) throw new APIError('The update request is empty.', 400)
  const reader = req.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return Buffer.concat(parts, size)
      size += value.byteLength
      if (size > limit) {
        void reader.cancel().catch(() => {})
        throw new APIError(message, 413)
      }
      parts.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

async function readJob(req: PayloadRequest): Promise<Record<string, unknown>> {
  if (!hasJsonContentType(req.headers)) throw new APIError('Choose an update action.', 400)
  const body = await readBody(req, 20 * 1024)
  try {
    const value: unknown = JSON.parse(body.toString('utf8'))
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value as Record<string, unknown>
  } catch {
    // Decoder messages can contain parts of the sign-in password.
  }
  throw new APIError('Choose an update action.', 400)
}

async function host(command: Parameters<typeof runHostUpdateJob>[0]) {
  const reply = await runHostUpdateJob(command).catch(() => {
    throw new APIError(unavailable, 503)
  })
  if (reply.result === 'busy') throw new APIError(alreadyRunning, 409)
  if (reply.result === 'refused')
    throw new APIError(`Refresh Update ${PRODUCT_NAME} and choose the update again.`, 409)
  if (reply.result === 'network') {
    // Check the internet answers this itself (`onlineCheckAnswer`); any other step needed it.
    if (command === 'check-online') return reply
    throw new APIError(NO_INTERNET_TODAY, 502)
  }
  if (!reply.id && reply.result !== 'ok') throw new APIError(unavailable, 503)
  return reply
}

const exact = (body: Record<string, unknown>, fields: string[]) =>
  Object.keys(body).length === fields.length && fields.every((field) => Object.hasOwn(body, field))

// The host lock serializes actual jobs. This guard also prevents two requests from racing to write
// the same short-lived audit ticket while password verification is in progress.
let starting = false
async function runJob(req: PayloadRequest) {
  const body = await readJob(req)
  const { job, id, from, version, confirmation, password, typed } = body
  if (job === 'find' || job === 'check-online' || job === 'verify' || job === 'download') {
    if (!isSiteAdmin(await refreshCaller(req))) throw new APIError('Forbidden', 403)
  }
  if (job === 'check-online' && exact(body, ['job']))
    return Response.json(await onlineCheckAnswer(await host(job)), { headers: noStore })
  if (job === 'find' && exact(body, ['job'])) {
    const { candidates, online } = await host(job)
    return Response.json({ candidates, online }, { headers: noStore })
  }
  if (
    job === 'verify' &&
    typeof id === 'string' &&
    updateId.test(id) &&
    exact(body, ['job', 'id'])
  ) {
    const reply = await host(`verify ${id}`)
    return Response.json({ id: reply.id }, { status: 202, headers: noStore })
  }
  if (
    job === 'download' &&
    typeof version === 'string' &&
    updateVersion.test(version) &&
    exact(body, ['job', 'version'])
  ) {
    const reply = await host(`download ${version}`)
    return Response.json({ id: reply.id }, { status: 202, headers: noStore })
  }
  const update =
    job === 'update' &&
    typeof id === 'string' &&
    updateId.test(id) &&
    typeof version === 'string' &&
    updateVersion.test(version) &&
    exact(body, ['job', 'id', 'from', 'version', 'password'])
  const goBack =
    job === 'go-back' &&
    typeof confirmation === 'string' &&
    updateId.test(confirmation) &&
    typed === 'GO BACK' &&
    exact(body, ['job', 'from', 'confirmation', 'password', 'typed'])
  if ((!update && !goBack) || typeof from !== 'string' || !updateVersion.test(from))
    throw new APIError('Check the update and any words you typed.', 400)
  if (typeof password !== 'string' || !password || Buffer.byteLength(password) > 16 * 1024)
    throw new APIError('Enter your sign-in password.', 400)
  if (starting) throw new APIError(alreadyRunning, 409)
  starting = true
  let ticket: string | undefined
  try {
    // Status can connect beside a running job. Password checks stay outside the host job lock.
    await reauthenticate(req, password)
    if ((await host('status')).status.busy) throw new APIError(alreadyRunning, 409)
    const caller = await refreshCaller(req)
    if (!isSiteAdmin(caller)) throw new APIError('Forbidden', 403)
    const run = randomUUID()
    const actor = Buffer.from(
      [...caller.name].slice(0, 128).join('') || String(caller.id),
    ).toString('hex')
    const path = join(UPDATE_PHONE_DIR, update ? `.intent-update-${id}` : '.intent-go-back--')
    const target = update ? version : confirmation
    try {
      const existing = await lstat(path).catch(() => undefined)
      // A process stopped before sending its command may leave the ticket behind.
      if (existing && Date.now() - existing.mtimeMs > 90_000) await unlink(path)
      await writeFile(path, `${run} ${caller.id} ${actor} ${from} ${target}\n`, {
        flag: 'wx',
        mode: 0o600,
      })
      ticket = path
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new APIError(alreadyRunning, 409)
      throw new APIError(unavailable, 503)
    }
    const reply = await host(update ? `update ${id}` : 'go-back')
    if (reply.id !== run) throw new APIError(unavailable, 503)
    return Response.json({ id: reply.id }, { status: 202, headers: noStore })
  } finally {
    if (ticket) await unlink(ticket).catch(() => {})
    starting = false
  }
}

async function uploadPart(req: PayloadRequest) {
  const contentType = req.headers.get('content-type')
  if (!contentType?.startsWith('multipart/form-data;'))
    throw new APIError('Choose update files to send.', 400)
  const body = await readBody(req, ARES_PART_BYTES + 32 * 1024)
  const form = await new Request('http://localhost', {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body: new Uint8Array(body),
  })
    .formData()
    .catch(() => null)
  if (!form) throw new APIError('Choose update files to send.', 400)
  const caller = await refreshCaller(req)
  if (!isSiteAdmin(caller)) throw new APIError('Forbidden', 403)
  const owner = Number(caller.id)
  const id = form.get('stagedZip')
  const action = form.get('action')
  if (action === 'start-zip' || action === 'zip-status') {
    const name = form.get('name')
    const size = Number(form.get('size'))
    const modified = form.get('lastModified')
    const lastModified =
      modified === null
        ? undefined
        : typeof modified === 'string' && /^-?\d+$/.test(modified)
          ? Number(modified)
          : NaN
    if (action === 'start-zip') {
      return Response.json(
        { id: await startStagedZip(owner, name, size, lastModified, undefined, 'update') },
        { headers: noStore },
      )
    }
    const status = stagedZipStatus(owner, id, { name, size, lastModified }, 'update')
    return status
      ? Response.json(status, { headers: noStore })
      : new Response(null, { status: 204, headers: noStore })
  }
  const offset = form.get('offset')
  const part = form.get('part')
  if (
    action !== 'zip-part' ||
    !part ||
    typeof part === 'string' ||
    typeof offset !== 'string' ||
    !/^\d+$/.test(offset)
  )
    throw new APIError('This part of the update file could not be read.', 400)
  await appendStagedPart(owner, id, Number(offset), part, 'update')
  return new Response(null, { status: 204, headers: noStore })
}

export const updateJobsEndpoints: Endpoint[] = [
  {
    path: '/update-control/status',
    method: 'get',
    async handler(req) {
      authorize(req)
      const [{ status }, backups] = await Promise.all([host('status'), collectBackupStatus()])
      status.backupsOK = backups.statements.some(
        ({ key, state }) => key.endsWith('freshness') && state === 'ok',
      )
      return Response.json(status, { headers: noStore })
    },
  },
  {
    path: '/update-control/run',
    method: 'post',
    async handler(req) {
      authorize(req)
      sameOrigin(req)
      return runJob(req)
    },
  },
  {
    path: '/update-control/upload',
    method: 'post',
    async handler(req) {
      authorize(req)
      sameOrigin(req)
      return uploadPart(req)
    },
  },
]
