import { APIError, type Payload, type PayloadRequest } from 'payload'

import type { PlanUpdate } from '../releaseDecision'
import { staleUpload } from './commit'
import type { indexAresFiles } from './folder'
import {
  allUploads,
  findStagedZip,
  findUpload,
  lock,
  release,
  unavailable,
  uploadById,
  type Upload,
} from './stagedZip'
import { signJob } from './tokens'
import type { UploadChoices, UploadReport } from './types'
import type { ZipFile, ZipFileEntry } from './zipFile'

export const ARES_UPLOAD_TASK = 'aresUpload' as const

export type Index = Awaited<ReturnType<typeof indexAresFiles>>
export type ZipHolder = { file?: ZipFile; entries?: Map<string, ZipFileEntry> }
export type Unit = Index['units'][number]
export type UnitCheck = {
  unit: Unit
  ids: string[]
  tokens: Record<PlanUpdate, string>
}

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
  if (
    !upload.checked ||
    job?.action !== 'check' ||
    job.state !== 'done' ||
    !job.report ||
    !job.tokens ||
    !job.units
  )
    throw new APIError(unavailable, 409)
  return { upload, job, report: job.report, tokens: job.tokens, choices: job.choices }
}

/**
 * Each unit's share of the import: the selected files it writes, counting each once. The check's
 * weights count every file in the ZIP, so they can't serve here: an import of 373 of 4,355 files
 * read "Importing… 695 of 4,355 files".
 */
export function importWeights(units: Pick<UnitCheck, 'ids'>[], selected: ReadonlySet<string>) {
  const seen = new Set<string>()
  return units.map(({ ids }) => {
    let weight = 0
    for (const id of ids) {
      if (!selected.has(id) || seen.has(id)) continue
      seen.add(id)
      weight++
    }
    return weight
  })
}

export async function queueBackgroundImport(
  req: PayloadRequest,
  checked: NonNullable<ReturnType<typeof checkedBackgroundUpload>>,
  choices: UploadChoices,
  selected: ReadonlySet<string>,
) {
  const { upload, job } = checked
  // Password and rate-limit checks yield to other requests. Claim the same review synchronously.
  const current = checkedBackgroundUpload(Number(req.user!.id), upload.id)
  if (current?.job !== job) throw new APIError(staleUpload, 409)
  await queueJob(req.payload, upload, {
    ...job,
    action: 'import',
    state: 'queued',
    queuedAt: Date.now(),
    phase: 'importing',
    // The import counts only the files it writes, so its total matches the Import button.
    done: 0,
    total: importWeights(job.units!, selected).reduce((total, weight) => total + weight, 0),
    counting: 'files',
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

// One check or import at a time keeps the server within its memory. The others wait their turn.
const turnKey = Symbol.for('lesson3.aresUploadTurn')
const turns = globalThis as typeof globalThis & { [turnKey]?: Promise<void> }

export async function takeTurn(work: () => Promise<void>) {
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
