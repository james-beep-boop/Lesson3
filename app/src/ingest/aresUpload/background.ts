/**
 * A ZIP sent in parts is checked and imported by a background job, one unit at a time, with the
 * folder import's index (`indexAresFiles`). The page can close. Reopening it shows the progress,
 * the report or the receipt. One check or import runs at a time on the server.
 */
import { createHmac } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { APIError, createLocalReq, type Payload, type PayloadRequest } from 'payload'

import { canImportDecks, isSiteAdmin, isSubjectAdminFor } from '../../access'
import { refreshCaller } from '../../endpoints/respond'
import { canonicalJson } from '../../lib/canonicalJson'
import { IngestError } from '../errors'
import { sha256 } from '../lessonManifest'
import type { PlanUpdate } from '../releaseDecision'
import { sendReleaseMessages } from '../releaseMessages'
import { taxonomyKey } from '../taxonomy'
import { checkAresUpload } from './check'
import { commitAresUpload, staleUpload } from './commit'
import { indexAresFiles } from './folder'
import { assertFreeSpace } from './freeSpace'
import {
  aresExpandedTooLarge,
  MAX_ARES_EXPANDED_BYTES,
  MAX_ARES_FILES,
  MAX_ARES_JSON_FILES,
  MAX_ARES_ZIP_ENTRIES,
} from './limits'
import {
  allUploads,
  filePath,
  findStagedZip,
  findUpload,
  lock,
  release,
  uploadById,
  type Upload,
} from './stagedZip'
import { checkedToken } from './tokens'
import type { UploadChoices, UploadContext, UploadReport, UploadRow } from './types'
import { openZipFile, type ZipFile, type ZipFileEntry } from './zipFile'

export const ARES_UPLOAD_TASK = 'aresUpload' as const

const unavailable = 'This ZIP upload is no longer available. Check the files again.'
const modes: PlanUpdate[] = ['replace', 'add-version']

type Index = Awaited<ReturnType<typeof indexAresFiles>>
type ZipHolder = { file?: ZipFile; entries?: Map<string, ZipFileEntry> }
type UnitCheck = { ids: string[]; weight: number; tokens: Record<PlanUpdate, string> }

export type BackgroundUpload = {
  action: 'check' | 'import'
  state: 'queued' | 'running' | 'done' | 'failed'
  queuedAt: number
  phase: 'reading' | 'checking' | 'importing'
  done: number
  total: number
  counting: 'files' | 'lessons'
  choices: UploadChoices
  selected?: string[]
  /** The check's report, then the import's receipt. */
  report?: UploadReport
  error?: string
  zip: ZipHolder
  index?: Index
  units?: UnitCheck[]
  /** The signed check token for each plan update choice. */
  tokens?: Record<PlanUpdate, string>
}

export type BackgroundStatus = Pick<
  BackgroundUpload,
  'action' | 'state' | 'phase' | 'done' | 'total' | 'counting' | 'error'
> & { uploadId: string; waiting: boolean; report?: UploadReport; choices?: UploadChoices }

export function signJob(payload: Payload, uploadId: string) {
  return createHmac('sha256', payload.secret)
    .update(canonicalJson(['ares-upload-job', uploadId]))
    .digest('hex')
}

async function queueJob(payload: Payload, upload: Upload, next: BackgroundUpload) {
  const previous = upload.background
  lock(upload)
  upload.background = next
  try {
    await payload.jobs.queue({
      task: ARES_UPLOAD_TASK,
      input: { uploadId: upload.id, signature: signJob(payload, upload.id) },
    })
  } catch (error) {
    upload.background = previous
    release(upload)
    throw error
  }
}

/** Queues a check of a complete ZIP sent in parts, or a new check of one checked before. */
export async function queueBackgroundCheck(
  req: PayloadRequest,
  source: { stagedZip: unknown } | { uploadId: unknown },
  choices: UploadChoices,
) {
  const owner = Number(req.user!.id)
  let upload: Upload
  if ('stagedZip' in source) {
    const staged = findStagedZip(owner, source.stagedZip)
    if (staged.zip.received !== staged.zip.size)
      throw new APIError('The ZIP upload is incomplete. Wait for all its parts.', 409)
    upload = staged.upload
  } else {
    upload = findUpload(owner, source.uploadId, true)
    if (!upload.background) throw new APIError(unavailable, 409)
  }
  const previous = upload.background
  await queueJob(req.payload, upload, {
    action: 'check',
    state: 'queued',
    queuedAt: Date.now(),
    phase: 'reading',
    done: 0,
    total: 0,
    counting: 'files',
    choices,
    // A new check reuses the index. The ZIP has not changed.
    zip: previous?.zip ?? {},
    index: previous?.index,
  })
  return upload.id
}

/** The checked background upload, for the import request. */
export function checkedBackgroundUpload(owner: number, id: unknown) {
  if (typeof id !== 'string' || !uploadById(id)?.background) return undefined
  const upload = findUpload(owner, id, true)
  const job = upload.background
  if (!upload.checked || !job?.report || !job.tokens || !job.units)
    throw new APIError(unavailable, 409)
  return { upload, report: job.report, tokens: job.tokens, choices: job.choices }
}

export async function queueBackgroundImport(
  req: PayloadRequest,
  upload: Upload,
  choices: UploadChoices,
  selected: ReadonlySet<string>,
) {
  const job = upload.background!
  await queueJob(req.payload, upload, {
    ...job,
    action: 'import',
    state: 'queued',
    queuedAt: Date.now(),
    phase: 'importing',
    done: 0,
    total: job.units!.reduce((total, { weight }) => total + weight, 0),
    choices,
    selected: [...selected],
    error: undefined,
  })
}

export function backgroundStatus(owner: number, id: string | null): BackgroundStatus | undefined {
  const upload =
    id === null
      ? allUploads().find((candidate) => candidate.owner === owner && candidate.background)
      : uploadById(id)
  const job = upload?.background
  if (
    !upload ||
    !job ||
    upload.owner !== owner ||
    (!upload.busy && upload.expiresAt <= Date.now())
  ) {
    if (id !== null) throw new APIError(unavailable, 404)
    return undefined
  }
  const finished = job.state === 'done' || job.state === 'failed'
  return {
    uploadId: upload.id,
    action: job.action,
    state: job.state,
    phase: job.phase,
    done: job.done,
    total: job.total,
    counting: job.counting,
    error: job.error,
    // Another upload is ahead of this one.
    waiting:
      job.state === 'queued' &&
      allUploads().some(({ background: other }) =>
        other && other !== job
          ? other.state === 'running' || (other.state === 'queued' && other.queuedAt < job.queuedAt)
          : false,
      ),
    ...(finished && job.report ? { report: job.report, choices: job.choices } : {}),
  }
}

/** Approval is checked again under the import's locks, as for an upload checked in one request. */
export function importAuthorization(req: PayloadRequest, choices: UploadChoices) {
  let siteAdmin = false
  const changed = () => new APIError('Your upload permissions changed. Check the files again.', 403)
  return {
    before: async () => {
      await refreshCaller(req)
      if (!canImportDecks(req.user))
        throw new APIError('Only administrators can upload these files.', 403)
      siteAdmin = isSiteAdmin(req.user)
      if (choices.planUpdate === 'replace' && !siteAdmin) throw changed()
    },
    after: async (current: UploadContext) => {
      const caller = await refreshCaller(req)
      if (
        siteAdmin
          ? !isSiteAdmin(caller)
          : current.locks.grades.some((id) => !isSubjectAdminFor(caller, id))
      )
        throw changed()
    },
  }
}

// One check or import at a time keeps the server within its memory. The others wait their turn.
const turnKey = Symbol.for('lesson3.aresUploadTurn')
const turns = globalThis as typeof globalThis & { [turnKey]?: Promise<void> }

async function takeTurn(work: () => Promise<void>) {
  const previous = turns[turnKey] ?? Promise.resolve()
  let finished!: () => void
  turns[turnKey] = new Promise((resolve) => (finished = resolve))
  try {
    await previous
    await work()
  } finally {
    finished()
  }
}

async function openZip(upload: Upload, holder: ZipHolder) {
  const file = await openZipFile(filePath(upload, 0), {
    maxEntries: MAX_ARES_ZIP_ENTRIES,
    maxFiles: MAX_ARES_FILES,
    maxExpandedBytes: MAX_ARES_EXPANDED_BYTES,
    tooManyFiles: `Choose up to ${MAX_ARES_FILES} files at a time.`,
    expandedTooLarge: aresExpandedTooLarge,
  })
  holder.file = file
  holder.entries = new Map(file.entries.map((entry) => [entry.name, entry]))
  return file
}

async function closeZip(holder: ZipHolder) {
  const file = holder.file
  holder.file = undefined
  await file?.close()
}

function readFrom(holder: ZipHolder) {
  return (name: string, max: number) => {
    const entry = holder.entries?.get(name)
    if (!holder.file || !entry) throw new IngestError(staleUpload)
    return holder.file.read(entry, max)
  }
}

const lessonsIn = (unit: Index['units'][number]) =>
  unit.files.reduce(
    (total, file) =>
      total + (file.kind === 'lesson-plan' && file.plan ? file.plan.lessons.length : 0),
    0,
  )

async function checkLarge(req: PayloadRequest, upload: Upload, job: BackgroundUpload) {
  const zip = await openZip(upload, job.zip)
  if (zip.entries.filter(({ name }) => /\.json$/i.test(name)).length > MAX_ARES_JSON_FILES)
    throw new IngestError(`Choose up to ${MAX_ARES_JSON_FILES} JSON files at a time.`)
  await assertFreeSpace(0, zip.expandedBytes)
  job.total = zip.entries.length
  job.index ??= await indexAresFiles(
    req,
    {
      set: 'zip-0',
      names: zip.entries.map(({ name }) => name),
      read: readFrom(job.zip),
      display: (name) => `${upload.names[0]}/${name}`,
    },
    { listUnknown: true, progress: (done) => (job.done = done) },
  )
  const index = job.index
  const lessons = index.units.map(lessonsIn)
  const byLesson = lessons.some(Boolean)
  const weights = index.units.map((unit, i) => (byLesson ? lessons[i] : unit.files.length))
  Object.assign(job, {
    phase: 'checking',
    counting: byLesson ? 'lessons' : 'files',
    done: 0,
    total: weights.reduce((total, weight) => total + weight, 0),
  })

  const rows = new Map<string, UploadRow>()
  if (index.manifest)
    rows.set('0', {
      id: '0',
      file: index.manifest,
      status: 'info',
      sentence: 'List of the files in this ARES release. It is used to check them and is not kept.',
      warnings: index.warnings,
    })
  const plans = new Map<number, UploadReport['plans'][number]>()
  const missing = new Map<string, UploadReport['missing'][number]>()
  const units: UnitCheck[] = []
  let taxonomyDecided = true
  let planUpdate = false
  for (const [i, unit] of index.units.entries()) {
    const { inputs, digest } = await index.readUnit(unit)
    const { report, tokenFor } = await checkAresUpload(req, inputs, digest, job.choices)
    units.push({
      ids: report.rows.map(({ id }) => id),
      weight: weights[i],
      tokens: { replace: tokenFor('replace'), 'add-version': tokenFor('add-version') },
    })
    // A picture used in two units is listed once.
    for (const row of report.rows) if (!rows.has(row.id)) rows.set(row.id, row)
    for (const plan of report.plans) plans.set(plan.id, plan)
    for (const item of report.missing) {
      const key = taxonomyKey(item)
      const known = missing.get(key)
      missing.set(key, known ? { ...known, files: [...known.files, ...item.files] } : item)
    }
    taxonomyDecided &&= report.taxonomyDecided
    planUpdate ||= Boolean(report.planUpdateCheckTokens)
    job.done += weights[i]
  }
  const tokens = Object.fromEntries(
    modes.map((mode) => [
      mode,
      checkedToken(
        req,
        upload.id,
        sha256(canonicalJson(units.map((unit) => unit.tokens[mode]))),
        mode,
      ),
    ]),
  ) as Record<PlanUpdate, string>
  job.units = units
  job.tokens = tokens
  job.report = {
    rows: [...rows.values()].sort((a, b) => Number(a.id) - Number(b.id)),
    plans: [...plans.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id - b.id),
    missing: [...missing.values()],
    taxonomyDecided,
    checkToken: tokens[job.choices.planUpdate ?? 'add-version'],
    ...(planUpdate ? { planUpdateCheckTokens: tokens } : {}),
    uploadId: upload.id,
    background: true,
  }
  upload.checked = true
}

async function importLarge(req: PayloadRequest, upload: Upload, job: BackgroundUpload) {
  const { index, units } = job
  if (!index || !units || !job.report) throw new APIError(unavailable, 409)
  await openZip(upload, job.zip)
  const mode = job.choices.planUpdate ?? 'add-version'
  const selected = new Set(job.selected)
  const authorization = importAuthorization(req, job.choices)
  const imported = new Set<string>()
  const created: NonNullable<UploadReport['created']> = []
  const bundles: Parameters<typeof sendReleaseMessages>[2]['bundles'] = []
  let error: string | undefined
  for (const [i, unit] of index.units.entries()) {
    const ids = new Set(units[i].ids.filter((id) => selected.has(id) && !imported.has(id)))
    try {
      if (ids.size) {
        const makeCheck = async () => {
          const { inputs, digest } = await index.readUnit(unit)
          return checkAresUpload(req, inputs, digest, job.choices)
        }
        const checked = await makeCheck()
        if (checked.report.checkToken !== units[i].tokens[mode]) throw new IngestError(staleUpload)
        const tx = await commitAresUpload(checked, ids, makeCheck, authorization)
        for (const id of ids) imported.add(id)
        created.push(...tx.created)
        bundles.push(...tx.messages.bundles)
      }
    } catch (caught) {
      const reason = userMessage(req.payload, caught, 'import')
      error = imported.size
        ? `The import stopped at ${unit.label}. ${reason} The files marked Added were imported.`
        : reason
      break
    }
    job.done += units[i].weight
  }
  const messageWarnings = await sendReleaseMessages(req.payload, upload.owner, { bundles })
  job.report = { ...job.report, imported: [...imported], created, messageWarnings, error }
  if (!error) {
    // Only the receipt is kept. The files are no longer needed.
    upload.spent = true
    await rm(upload.directory, { recursive: true, force: true })
  }
}

function userMessage(payload: Payload, error: unknown, action: 'check' | 'import') {
  // 507: not enough free space.
  if (
    error instanceof IngestError ||
    (error instanceof APIError && (error.status < 500 || error.status === 507))
  )
    return error.message
  payload.logger.error({ err: error }, `ARES upload ${action} failed`)
  return action === 'check'
    ? "Couldn't check the files. Please try again."
    : "Couldn't import the files. Please try again."
}

/** The job's work. Does nothing when the upload is gone, for example after a restart. */
export async function runBackgroundUpload(payload: Payload, uploadId: string) {
  const upload = uploadById(uploadId)
  const job = upload?.background
  if (!upload || !job || job.state !== 'queued') return
  await takeTurn(async () => {
    job.state = 'running'
    try {
      const user = await payload.findByID({
        collection: 'users',
        id: upload.owner,
        depth: 0,
        disableErrors: true,
      })
      if (!user || !canImportDecks(user))
        throw new APIError('Only administrators can upload these files.', 403)
      const req = await createLocalReq({ user: { ...user, collection: 'users' } }, payload)
      if (job.action === 'check') await checkLarge(req, upload, job)
      else await importLarge(req, upload, job)
      job.state = 'done'
    } catch (error) {
      job.state = 'failed'
      job.error = userMessage(payload, error, job.action)
      // A check that failed cannot be imported. Choosing the ZIP again offers to check it again.
      if (job.action === 'check') {
        upload.checked = false
        job.report = undefined
      }
    } finally {
      await closeZip(job.zip)
      release(upload)
    }
  })
}
