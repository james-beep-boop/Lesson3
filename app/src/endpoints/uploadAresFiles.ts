import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { canImportDecks, isSiteAdmin, isStaffUser } from '../access'
import {
  backgroundStatus,
  checkedBackgroundUpload,
  queueBackgroundCheck,
  queueBackgroundImport,
} from '../ingest/aresUpload/backgroundJobs'
import { importAuthorization } from '../ingest/aresUpload/background'
import { checkAresUpload } from '../ingest/aresUpload/check'
import { commitAresUpload, staleUpload as stale } from '../ingest/aresUpload/commit'
import {
  changedUnanswered,
  includesReplacement,
  selectedRows,
  versionUnanswered,
} from '../ingest/aresUpload/selection'
import type { readAresUpload } from '../ingest/aresUpload/inputs'
import {
  aresDirectTooLarge,
  MAX_ARES_DIRECT_BYTES,
  MAX_ARES_FILES,
  MAX_ARES_REQUEST_BYTES,
} from '../ingest/aresUpload/limits'
import {
  appendStagedPart,
  cancelAresUpload,
  checkTemporaryUpload,
  stagedZipStatus,
  startStagedZip,
  withCheckedUpload,
} from '../ingest/aresUpload/stagedZip'
import { checkedToken, matchesToken, signUpload } from '../ingest/aresUpload/tokens'
import type { UploadChoices, UploadReport, UploadRow } from '../ingest/aresUpload/types'
import { IngestError } from '../ingest/errors'
import { isPlanUpdate } from '../ingest/releaseDecision'
import { sendReleaseMessages } from '../ingest/releaseMessages'
import { isObject } from '../ingest/resourceLinks'
import { MAX_SUBJECT_NAME_LENGTH, taxonomyKey } from '../ingest/taxonomy'
import { canonicalJson } from '../lib/canonicalJson'
import { enforceUserRateLimit } from '../lib/rateLimit'
import { reauthenticateUpload } from './reauthenticate'
import { assertDeclaredBodyWithin } from './respond'

const tokenPattern = /^[a-f0-9]{64}$/

function unverifiedCookieClaims(value: string, now: number) {
  try {
    const parts = decodeURI(value).split('.')
    if (parts.length !== 3 || !parts[1]) return null
    const claims: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    if (!isObject(claims)) return null
    const { exp } = claims
    return {
      expiresInSeconds: typeof exp === 'number' && Number.isFinite(exp) ? exp - now : null,
      sidPresent: Object.hasOwn(claims, 'sid'),
    }
  } catch {
    return null
  }
}

function logRejectedSignIn(req: PayloadRequest) {
  const { cookiePrefix, csrf } = req.payload.config
  const cookieName = `${cookiePrefix}-token`
  // Keep duplicates. Payload's cookie parser collapses them to a single value.
  const cookies = (req.headers.get('Cookie') ?? '').split(';').flatMap((cookie) => {
    const [name, ...value] = cookie.split('=')
    return name.trim() === cookieName && value.length ? [value.join('=')] : []
  })
  const origin = req.headers.get('Origin')
  const secFetchSite = req.headers.get('Sec-Fetch-Site')
  const now = Math.floor(Date.now() / 1000)
  req.payload.logger.warn(
    {
      tokenCookiePresent: cookies.length > 0,
      tokenCookieCount: cookies.length,
      // Only log browser-shaped values from these headers.
      origin:
        origin && origin !== 'null' && URL.parse(origin)?.origin !== origin ? 'invalid' : origin,
      secFetchSite:
        secFetchSite && !['same-origin', 'same-site', 'cross-site', 'none'].includes(secFetchSite)
          ? 'invalid'
          : secFetchSite,
      originInCsrf: origin !== null && csrf.includes(origin),
      unverifiedTokenClaims: cookies.map((cookie) => unverifiedCookieClaims(cookie, now)),
    },
    'ARES upload sign-in rejected',
  )
}

function readChoices(field: FormDataEntryValue | null): UploadChoices {
  const invalid = () => new APIError('Check the choices for these files.', 400)
  if (field === null) return { destinations: {}, replace: [] }
  if (typeof field !== 'string' || field.length > 1_000_000) throw invalid()
  const raw: unknown = JSON.parse(field)
  if (!isObject(raw)) throw invalid()
  const { taxonomy, destinations, replace, replaceAll, planUpdate } = raw
  if (
    !isObject(destinations) ||
    !Array.isArray(replace) ||
    (replaceAll !== undefined && typeof replaceAll !== 'boolean') ||
    (planUpdate !== undefined && !isPlanUpdate(planUpdate)) ||
    Object.keys(destinations).length > MAX_ARES_FILES ||
    replace.length > MAX_ARES_FILES
  )
    throw invalid()
  const choices: UploadChoices = { destinations: {}, replace: [], replaceAll, planUpdate }
  for (const [id, value] of Object.entries(destinations)) {
    if (
      !/^\d{1,4}$/.test(id) ||
      !isObject(value) ||
      typeof value.plan !== 'number' ||
      !Number.isInteger(value.plan) ||
      !value.plan ||
      value.plan > 2_147_483_647 ||
      value.plan < -MAX_ARES_FILES ||
      typeof value.lesson !== 'number' ||
      !Number.isSafeInteger(value.lesson) ||
      value.lesson < 1
    )
      throw invalid()
    choices.destinations[id] = { plan: value.plan, lesson: value.lesson }
  }
  for (const id of replace) {
    if (typeof id !== 'string' || !/^\d{1,4}$/.test(id)) throw invalid()
    choices.replace.push(id)
  }
  choices.replace = [...new Set(choices.replace)].sort()
  if (taxonomy !== undefined) {
    if (!Array.isArray(taxonomy) || taxonomy.length > MAX_ARES_FILES) throw invalid()
    choices.taxonomy = taxonomy
      .map((key) => {
        if (
          !isObject(key) ||
          typeof key.subject !== 'string' ||
          !key.subject.trim() ||
          key.subject.length > MAX_SUBJECT_NAME_LENGTH ||
          typeof key.grade !== 'number' ||
          !Number.isInteger(key.grade) ||
          key.grade < 1 ||
          key.grade > 12
        )
          throw invalid()
        return { subject: key.subject.trim(), grade: key.grade }
      })
      .sort((a, b) => taxonomyKey(a).localeCompare(taxonomyKey(b)))
  }
  return choices
}

function allRowsForbidden(rows: UploadRow[]) {
  const files = rows.filter(({ status }) => status !== 'info')
  return files.length > 0 && files.every(({ status, denied }) => status === 'refused' && denied)
}

function assertImportable(report: UploadReport, choices: UploadChoices) {
  if (
    allRowsForbidden(report.rows) ||
    report.rows.some((row) => row.denied && choices.replace.includes(row.id))
  )
    throw new APIError('You do not have permission to import that file.', 403)
  // Changed files need an answer (update them, or keep the copies here); no answer writes nothing.
  if (changedUnanswered(report.rows, choices))
    throw new APIError('Choose what to do with the changed files, then import.', 400)
  if (versionUnanswered(report.rows, choices))
    throw new APIError('Choose Replace or Add as a new version, then import.', 400)
}

const signInRejected =
  'Your sign-in was not accepted for this upload. Sign out, sign in again, and retry.'
const adminsOnly = 'Only administrators can upload these files.'

/** Progress, report or receipt of the caller's ZIP that is checked and imported in the background. */
export const uploadAresFilesStatusEndpoint: Endpoint = {
  path: '/ares-upload',
  method: 'get',
  handler: async (req) => {
    if (!isStaffUser(req.user)) throw new APIError(signInRejected, 401)
    if (!canImportDecks(req.user)) throw new APIError(adminsOnly, 403)
    const status = backgroundStatus(Number(req.user.id), req.searchParams.get('uploadId'))
    const headers = { 'Cache-Control': 'no-store' }
    return status
      ? Response.json(status, { headers })
      : new Response(null, { status: 204, headers })
  },
}

export const uploadAresFilesEndpoint: Endpoint = {
  path: '/ares-upload',
  method: 'post',
  handler: async (req) => {
    if (!isStaffUser(req.user)) {
      logRejectedSignIn(req)
      throw new APIError(signInRejected, 401)
    }
    if (!canImportDecks(req.user)) throw new APIError(adminsOnly, 403)
    assertDeclaredBodyWithin(req, MAX_ARES_REQUEST_BYTES, aresDirectTooLarge)
    const form = await req.formData?.().catch(() => null)
    if (!form) throw new APIError('Choose files or a folder to upload.', 400)
    const action = form.get('action') ?? 'check'
    const owner = Number(req.user.id)
    const staged = form.get('stagedZip')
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
      if (action === 'zip-status') {
        const status = stagedZipStatus(owner, staged, { name, size, lastModified })
        return status ? Response.json(status) : new Response(null, { status: 204 })
      }
      const expanded = form.get('expandedSize')
      const expandedSize =
        expanded === null
          ? undefined
          : typeof expanded === 'string' && /^\d+$/.test(expanded)
            ? Number(expanded)
            : NaN
      return Response.json({
        id: await startStagedZip(owner, name, size, lastModified, expandedSize),
      })
    }
    if (action === 'zip-part') {
      const part = form.get('part')
      const offset = form.get('offset')
      if (!part || typeof part === 'string' || typeof offset !== 'string' || !/^\d+$/.test(offset))
        throw new APIError('The ZIP part could not be read.', 400)
      await appendStagedPart(owner, staged, Number(offset), part)
      return new Response(null, { status: 204 })
    }
    if (action === 'cancel-zip' || action === 'cancel') {
      await cancelAresUpload(owner, action === 'cancel-zip' ? staged : form.get('uploadId'))
      return new Response(null, { status: 204 })
    }
    if (action !== 'check' && action !== 'select' && action !== 'import')
      throw new APIError('Choose Upload and review or Import.', 400)
    let choices: UploadChoices
    try {
      choices = readChoices(form.get('choices'))
    } catch (error) {
      if (error instanceof SyntaxError)
        throw new APIError('Check the choices for these files.', 400)
      throw error
    }
    if (choices.planUpdate === 'replace' && !isSiteAdmin(req.user))
      throw new APIError(
        'Only a Site administrator can replace a lesson plan with version 1.0.0.',
        403,
      )
    const check = async (upload: Awaited<ReturnType<typeof readAresUpload>>, uploadId: string) => {
      const result = await checkAresUpload(req, upload.inputs, upload.digest, choices)
      const { report } = result
      if (upload.systemJunkSkipped) report.systemJunkSkipped = upload.systemJunkSkipped
      report.checkToken = checkedToken(req, uploadId, report.checkToken, choices.planUpdate)
      const tokens = report.planUpdateCheckTokens
      if (tokens) {
        tokens.replace = checkedToken(req, uploadId, tokens.replace, 'replace')
        tokens['add-version'] = checkedToken(req, uploadId, tokens['add-version'], 'add-version')
      }
      return result
    }

    if (action === 'check' && form.get('background') === '1') {
      // A ZIP sent in parts, or a new check of one, runs as a background job.
      const uploadId = form.get('uploadId')
      if (form.has('files') || form.has('paths') || (staged === null) === (uploadId === null))
        throw new APIError('Choose a ZIP file or a folder for this upload.', 400)
      const id = await queueBackgroundCheck(
        req,
        staged !== null ? { stagedZip: staged } : { uploadId },
        choices,
      )
      return Response.json({ uploadId: id }, { status: 202 })
    }

    if (action === 'check') {
      const files = form.getAll('files').filter((file): file is File => typeof file !== 'string')
      if (files.reduce((total, file) => total + file.size, 0) > MAX_ARES_DIRECT_BYTES)
        throw new APIError(aresDirectTooLarge, 413)
      if (files.length > MAX_ARES_FILES)
        throw new APIError(`Choose between 1 and ${MAX_ARES_FILES} files.`, 400)
      try {
        const pathField = form.get('paths')
        if (staged !== null && (typeof staged !== 'string' || files.length || pathField !== null))
          throw new APIError('Choose a ZIP file or a folder for this upload.', 400)
        const paths: unknown = typeof pathField === 'string' ? JSON.parse(pathField) : undefined
        if (
          paths !== undefined &&
          (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string'))
        )
          throw new IngestError('Choose one folder and keep its file paths.')
        return await checkTemporaryUpload(
          owner,
          typeof staged === 'string' ? { stagedZip: staged } : { files, paths },
          async (upload, uploadId) => {
            const { report, ctx } = await check(upload, uploadId)
            return Response.json(
              { ...report, uploadId },
              {
                status: allRowsForbidden(report.rows)
                  ? 403
                  : ctx.missingDestination &&
                      report.rows.filter(({ status }) => status !== 'info').length === 1
                    ? 404
                    : 200,
              },
            )
          },
        )
      } catch (error) {
        if (error instanceof IngestError || error instanceof SyntaxError)
          throw new APIError(error.message, 400)
        throw error
      }
    }

    const uploadId = form.get('uploadId')
    if (typeof uploadId !== 'string' || form.has('files') || form.has('paths') || staged !== null)
      throw new APIError(stale, 409)
    const token = form.get('checkToken')
    const background = action === 'import' && checkedBackgroundUpload(owner, uploadId)
    if (background) {
      if (
        typeof token !== 'string' ||
        !matchesToken(signUpload(req, 'confirm', token, choices), form.get('confirmToken'))
      )
        throw new APIError(stale, 409)
      const limited = await enforceUserRateLimit(req, 'upload')
      if (limited) return limited
      const { report, tokens, choices: checkedWith } = background
      // Destinations and new subjects are part of the check. The job checks each unit again.
      const checkedChoices = (value: UploadChoices) =>
        canonicalJson([value.taxonomy ?? null, value.destinations])
      if (
        !report.taxonomyDecided ||
        !matchesToken(tokens[choices.planUpdate ?? 'add-version'], token) ||
        checkedChoices(choices) !== checkedChoices(checkedWith)
      )
        throw new APIError(stale, 409)
      assertImportable(report, choices)
      const selected = selectedRows(report.rows, choices)
      if (includesReplacement(report.rows, selected))
        await reauthenticateUpload(req, form.get('password'))
      await queueBackgroundImport(req, background, choices, selected)
      return Response.json({ uploadId }, { status: 202 })
    }
    return withCheckedUpload(owner, uploadId, action, async (read) => {
      if (action === 'select') {
        // Sign the choices for this copy. Import rechecks its bytes and the current records.
        const digest = typeof token === 'string' ? token.split('.')[0] : ''
        if (
          !tokenPattern.test(digest) ||
          !matchesToken(checkedToken(req, uploadId, digest, choices.planUpdate), token)
        )
          throw new APIError(stale, 409)
        return Response.json({ confirmToken: signUpload(req, 'confirm', token, choices) })
      }

      if (
        typeof token !== 'string' ||
        !matchesToken(signUpload(req, 'confirm', token, choices), form.get('confirmToken'))
      )
        throw new APIError(stale, 409)
      const limited = await enforceUserRateLimit(req, 'upload')
      if (limited) return limited

      const upload = await read()
      const makeCheck = () => check(upload, uploadId)
      const checked = await makeCheck()
      const { report } = checked
      if (!report.taxonomyDecided || !matchesToken(report.checkToken, token))
        throw new APIError(stale, 409)
      assertImportable(report, choices)
      const selected = selectedRows(report.rows, choices)
      if (!selected.size) return Response.json({ ...report, imported: [] })

      if (includesReplacement(report.rows, selected)) {
        // The password is checked on the import request for these signed choices only. The select
        // token never carries password approval, and the same check must still pass under lock.
        await reauthenticateUpload(req, form.get('password'))
      }

      let tx
      try {
        tx = await commitAresUpload(checked, selected, makeCheck, importAuthorization(req, choices))
      } catch (error) {
        if (error instanceof IngestError) throw new APIError(stale, 409)
        throw error
      }
      const messageWarnings = await sendReleaseMessages(req.payload, owner, tx.messages)
      return Response.json({
        ...report,
        imported: [...selected],
        messageWarnings,
        cleanupWarnings: tx.cleanupWarnings,
        created: tx.created,
      })
    })
  },
}
