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
import { isSystemJunkFile } from '../../lib/systemJunkFile'
import { IngestError } from '../errors'
import type { CreatedTaxonomyRecord } from '../index'
import { sha256 } from '../lessonManifest'
import type { PlanUpdate } from '../releaseDecision'
import { sendReleaseMessages } from '../releaseMessages'
import { taxonomyKey } from '../taxonomy'
import { checkAresUpload } from './check'
import { commitAresUpload, staleUpload, type CheckSummary } from './commit'
import { indexAresFiles, indexedReleaseRefusal, releaseRefusalMessage } from './folder'
import { assertFreeSpace } from './freeSpace'
import { isBuildLogFile } from './inputs'
import {
  aresExpandedTooLarge,
  MAX_ARES_EXPANDED_BYTES,
  MAX_ARES_FILES,
  MAX_ARES_JSON_FILES,
  MAX_ARES_ZIP_ENTRIES,
} from './limits'
import { loadOfficialPlans } from './plans'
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
type Unit = Index['units'][number]
type UnitCheck = { unit: Unit; ids: string[]; weight: number; tokens: Record<PlanUpdate, string> }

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
    // The check's total: the units' weights and, when counting files, the list of files.
    done: job.total - job.units!.reduce((total, { weight }) => total + weight, 0),
    total: job.total,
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

const lessonsIn = (unit: Unit) =>
  unit.files.reduce(
    (total, file) =>
      total + (file.kind === 'lesson-plan' && file.plan ? file.plan.lessons.length : 0),
    0,
  )

function unitTaxonomy(unit: Unit) {
  return unit.files.flatMap(({ kind, plan, error }) =>
    kind === 'lesson-plan' && plan && !error
      ? [taxonomyKey({ subject: plan.subject.trim(), grade: plan.grade })]
      : [],
  )
}

async function checkUnit(
  req: PayloadRequest,
  index: Index,
  unit: Unit,
  choices: UploadChoices,
  options: Parameters<typeof checkAresUpload>[4] = {},
) {
  const taxonomy = new Set(unitTaxonomy(unit))
  const { inputs, digest } = await index.readUnit(unit)
  return checkAresUpload(
    req,
    inputs,
    digest,
    { ...choices, taxonomy: choices.taxonomy?.filter((key) => taxonomy.has(taxonomyKey(key))) },
    { ...options, background: true },
  )
}

/**
 * Each unit's share of the files, counting each file once: a picture several presentations use is
 * checked with each of their units, but the report lists it once.
 */
export function fileWeights(units: Pick<Unit, 'files'>[]) {
  const seen = new Set<string>()
  return units.map(({ files }) => {
    let weight = 0
    for (const { id } of files) {
      if (seen.has(id)) continue
      seen.add(id)
      weight++
    }
    return weight
  })
}

const writable = (row: UploadRow) => row.status === 'new' || row.status === 'replace'

function mergeRow(rows: Map<string, UploadRow>, row: UploadRow) {
  const first = rows.get(row.id)
  if (!first) rows.set(row.id, row)
  else if (writable(row)) {
    // A shared picture can have a new or replaced attachment even if another unit has it already.
    const summary = first.status === 'replace' ? first : row
    rows.set(row.id, {
      ...summary,
      requires: [
        ...new Set([...(writable(first) ? (first.requires ?? []) : []), ...(row.requires ?? [])]),
      ],
      warnings: [...new Set([...(first.warnings ?? []), ...(row.warnings ?? [])])],
    })
  }
}

export async function checkLarge(req: PayloadRequest, upload: Upload, job: BackgroundUpload) {
  const zip = await openZip(upload, job.zip)
  // Refuse early by name. Indexing also counts JSON objects under other names.
  if (
    zip.entries.filter(
      ({ name }) => !isSystemJunkFile(name) && !isBuildLogFile(name) && /\.json$/i.test(name),
    ).length > MAX_ARES_JSON_FILES
  )
    throw new IngestError(`Choose up to ${MAX_ARES_JSON_FILES} JSON files at a time.`)
  await assertFreeSpace(0, zip.expandedBytes)
  // Folders are not entries. Mac system files are, but the report doesn't count them as files.
  job.total = zip.entries.filter(({ name }) => !isSystemJunkFile(name)).length
  const previousIndex = job.index
  const index =
    previousIndex ??
    (await indexAresFiles(
      req,
      {
        set: 'zip-0',
        names: zip.entries.map(({ name }) => name),
        read: readFrom(job.zip),
        display: (name) => `${upload.names[0]}/${name}`,
      },
      {
        listUnknown: true,
        progress: (done) => (job.done = done),
        maxJsonFiles: MAX_ARES_JSON_FILES,
      },
    ))
  job.index = index
  const grouped = index.unitsFor(job.choices.destinations)
  const taxonomy = new Set(grouped.flatMap(unitTaxonomy))
  const stray = job.choices.taxonomy?.filter((key) => !taxonomy.has(taxonomyKey(key)))
  if (stray?.length)
    throw new IngestError(
      `Approved items not needed by these files: ${stray.map(({ subject, grade }) => `${subject} — Grade ${grade}`).join(', ')}. Nothing was imported; upload again.`,
    )
  const lessons = grouped.map(lessonsIn)
  const byLesson = lessons.some(Boolean)
  const weights = byLesson ? lessons : fileWeights(grouped)
  // The list of files is a row of the report too, so a count of files includes it from the start.
  const listed = !byLesson && index.manifest ? 1 : 0
  Object.assign(job, {
    phase: 'checking',
    counting: byLesson ? 'lessons' : 'files',
    done: listed,
    total: listed + weights.reduce((total, weight) => total + weight, 0),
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
  let refusal: string | undefined
  // The first check can reuse the index's read. A later check of the same ZIP needs a fresh list.
  const officialPlans = previousIndex ? await loadOfficialPlans(req) : index.officialPlans
  for (const [i, unit] of grouped.entries()) {
    const { ctx, report, tokenFor } = await checkUnit(req, index, unit, job.choices, {
      officialPlans,
    })
    if (ctx.refusedSets.size) refusal ??= releaseRefusalMessage(report.rows, ctx.refusedSets)
    units.push({
      unit,
      ids: report.rows.filter(writable).map(({ id }) => id),
      weight: weights[i],
      tokens: { replace: tokenFor('replace'), 'add-version': tokenFor('add-version') },
    })
    for (const row of report.rows) mergeRow(rows, row)
    const incoming = new Set(ctx.plans.filter(({ from }) => from).map(({ id }) => id))
    for (const plan of report.plans) {
      // Prefer an incoming Official over the saved version listed by other units' pickers.
      if (!plans.has(plan.id) || incoming.has(plan.id)) plans.set(plan.id, plan)
    }
    for (const item of report.missing) {
      const key = taxonomyKey(item)
      const known = missing.get(key)
      missing.set(key, known ? { ...known, files: [...known.files, ...item.files] } : item)
    }
    taxonomyDecided &&= report.taxonomyDecided
    planUpdate ||= Boolean(report.planUpdateCheckTokens)
    job.done += weights[i]
  }
  if (refusal) {
    for (const [id, row] of rows)
      rows.set(id, {
        id,
        file: row.file,
        kind: row.kind,
        status: 'refused',
        sentence: row.sentence,
        detail:
          id === '0'
            ? refusal
            : row.status === 'refused'
              ? row.detail
              : 'This file comes with a lesson set that could not be uploaded. See LESSONS.json.',
        denied: row.denied,
        warnings: row.warnings,
      })
    plans.clear()
    missing.clear()
    taxonomyDecided = true
    planUpdate = false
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
  const reportRows = [...rows.values()].sort((a, b) => Number(a.id) - Number(b.id))
  job.report = {
    rows: reportRows,
    plans: reportRows.some(({ picker }) => picker)
      ? [...plans.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id - b.id)
      : [],
    missing: [...missing.values()],
    taxonomyDecided,
    checkToken: tokens[job.choices.planUpdate ?? 'add-version'],
    ...(planUpdate ? { planUpdateCheckTokens: tokens } : {}),
    uploadId: upload.id,
    background: true,
    ...(index.systemJunkSkipped ? { systemJunkSkipped: index.systemJunkSkipped } : {}),
  }
  upload.checked = true
}

/**
 * Checks a unit before its locks are taken, and keeps only what the import compares. The unit is
 * checked again under the locks, so the first check's files can be freed meanwhile.
 */
export async function firstCheck(
  makeCheck: () => Promise<{ ctx: UploadContext; report: UploadReport }>,
  token: string,
): Promise<CheckSummary> {
  const { ctx, report } = await makeCheck()
  if (report.checkToken !== token) throw new IngestError(staleUpload)
  return {
    ctx: { req: ctx.req, locks: ctx.locks },
    report: { rows: report.rows, missing: report.missing, checkToken: report.checkToken },
  }
}

async function importLarge(req: PayloadRequest, upload: Upload, job: BackgroundUpload) {
  const { index, units } = job
  if (!index || !units || !job.report) throw new APIError(unavailable, 409)
  await openZip(upload, job.zip)
  const mode = job.choices.planUpdate ?? 'add-version'
  const selected = new Set(job.selected)
  const refusal = selected.size && (await indexedReleaseRefusal(req, index))
  if (refusal) throw new IngestError(refusal)
  const authorization = importAuthorization(req, job.choices)
  const imported = new Set<string>()
  const createdHere = new Map<string, CreatedTaxonomyRecord>()
  const created: NonNullable<UploadReport['created']> = []
  const bundles: Parameters<typeof sendReleaseMessages>[2]['bundles'] = []
  let error: string | undefined
  let officialPlans: Index['officialPlans'] | undefined
  for (const { unit, ids, tokens, weight } of units) {
    // A picture's single report row can stand for a separate write in each unit.
    const writing = new Set(ids.filter((id) => selected.has(id)))
    try {
      if (writing.size) {
        officialPlans ??= await loadOfficialPlans(req)
        const checked = await firstCheck(
          () => checkUnit(req, index, unit, job.choices, { createdHere, officialPlans }),
          tokens[mode],
        )
        // Earlier units may have installed Official plans. Read them again under the locks.
        const tx = await commitAresUpload(
          checked,
          writing,
          () => checkUnit(req, index, unit, job.choices, { createdHere }),
          authorization,
        )
        for (const id of writing) imported.add(id)
        for (const item of tx.createdTaxonomy) createdHere.set(taxonomyKey(item), item)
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
    job.done += weight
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
    if (upload.background !== job || job.state !== 'queued') return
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
