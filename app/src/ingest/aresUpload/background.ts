/**
 * A ZIP sent in parts is checked and imported by a background job, one unit at a time, with the
 * folder import's index (`indexAresFiles`). The page can close. Reopening it shows the progress,
 * the report or the receipt. One check or import runs at a time on the server.
 */
import { rm } from 'node:fs/promises'
import { APIError, createLocalReq, type Payload, type PayloadRequest } from 'payload'

import { canImportDecks, isSiteAdmin, isSubjectAdminFor } from '../../access'
import { refreshCaller } from '../../endpoints/respond'
import { canonicalJson } from '../../lib/canonicalJson'
import { isSystemJunkFile } from '../../lib/systemJunkFile'
import { IngestError } from '../errors'
import type { CreatedTaxonomyRecord } from '../types'
import { sha256 } from '../lessonManifest'
import type { PlanUpdate } from '../releaseDecision'
import { sendReleaseMessages } from '../releaseMessages'
import { taxonomyKey, unusedTaxonomyApprovals } from '../taxonomy'
import {
  importWeights,
  takeTurn,
  type BackgroundUpload,
  type Index,
  type Unit,
  type UnitCheck,
  type ZipHolder,
} from './backgroundJobs'
import { checkAresUpload } from './check'
import { commitAresUpload, staleUpload, type CheckSummary } from './commit'
import { indexAresFiles, indexedReleaseRefusal, releaseRefusalMessage } from './folder'
import { assertFreeSpace } from './freeSpace'
import { isBuildLogFile } from './inputs'
import { aresTooManyJson, aresZipLimits, MAX_ARES_JSON_FILES } from './limits'
import { loadOfficialPlans } from './plans'
import { filePath, release, unavailable, uploadById, type Upload } from './stagedZip'
import { checkedToken } from './tokens'
import type { CleanupWarning, UploadChoices, UploadContext, UploadReport, UploadRow } from './types'
import { openZipFile } from './zipFile'

const modes: PlanUpdate[] = ['replace', 'add-version']

/** Approval is checked again under the import's locks, as for an upload checked in one request. */
export function importAuthorization(req: PayloadRequest, choices: UploadChoices) {
  let siteAdmin = false
  const changed = () => new APIError('Your upload permissions changed. Check the files again.', 403)
  return {
    before: async () => {
      const caller = await refreshCaller(req)
      if (!canImportDecks(caller))
        throw new APIError('Only administrators can upload these files.', 403)
      siteAdmin = isSiteAdmin(caller)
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

async function openZip(upload: Upload, holder: ZipHolder) {
  const file = await openZipFile(filePath(upload, 0), aresZipLimits)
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
  return unit.files.flatMap(({ kind, plan, error, documentConflict }) =>
    kind === 'lesson-plan' && plan && !error && !documentConflict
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
    throw new IngestError(aresTooManyJson())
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
  if (stray?.length) throw new IngestError(unusedTaxonomyApprovals(stray))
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
  const cleanupWarnings: CleanupWarning[] = []
  const bundles: Parameters<typeof sendReleaseMessages>[2]['bundles'] = []
  let error: string | undefined
  let officialPlans: Index['officialPlans'] | undefined
  const weights = importWeights(units, selected)
  for (const [i, { unit, ids, tokens }] of units.entries()) {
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
        cleanupWarnings.push(...tx.cleanupWarnings)
        bundles.push(...tx.messages.bundles)
      }
    } catch (caught) {
      const reason = userMessage(req.payload, caught, 'import')
      error = imported.size
        ? `The import stopped at ${unit.label}. ${reason} The files marked Added were imported.`
        : reason
      break
    }
    job.done += weights[i]
  }
  const messageWarnings = await sendReleaseMessages(req.payload, upload.owner, { bundles })
  job.report = {
    ...job.report,
    imported: [...imported],
    created,
    messageWarnings,
    cleanupWarnings,
    error,
  }
  if (!error) {
    // Only the receipt is kept. The files are no longer needed.
    upload.spent = true
    await rm(upload.directory, { recursive: true, force: true }).catch((err) => {
      req.payload.logger.error({ err }, 'Could not remove a temporary ARES upload')
    })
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
      await closeZip(job.zip).catch((err) => {
        payload.logger.error({ err }, 'Could not close a temporary ARES upload')
      })
      release(upload)
    }
  })
}
