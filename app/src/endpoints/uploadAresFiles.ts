import { createHmac, timingSafeEqual } from 'node:crypto'
import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { canImportDecks, isSiteAdmin, isSubjectAdminFor } from '../access'
import { checkAresUpload } from '../ingest/aresUpload/check'
import { commitAresUpload, staleUpload as stale } from '../ingest/aresUpload/commit'
import { includesReplacement, selectedRows } from '../ingest/aresUpload/selection'
import { readAresUpload } from '../ingest/aresUpload/inputs'
import {
  aresDirectTooLarge,
  MAX_ARES_DIRECT_BYTES,
  MAX_ARES_FILES,
  MAX_ARES_REQUEST_BYTES,
} from '../ingest/aresUpload/limits'
import {
  appendStagedPart,
  cancelStagedZip,
  startStagedZip,
  withStagedZip,
} from '../ingest/aresUpload/stagedZip'
import type { UploadChoices } from '../ingest/aresUpload/types'
import { IngestError } from '../ingest/errors'
import { isPlanUpdate, type PlanUpdate } from '../ingest/releaseDecision'
import { sendReleaseMessages } from '../ingest/releaseMessages'
import { isObject } from '../ingest/resourceLinks'
import { MAX_SUBJECT_NAME_LENGTH, taxonomyKey } from '../ingest/taxonomy'
import { canonicalJson } from '../lib/canonicalJson'
import { enforceUserRateLimit } from '../lib/rateLimit'
import { reauthenticateUpload } from './reauthenticate'
import { assertDeclaredBodyWithin, refreshCaller } from './respond'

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

function sign(req: PayloadRequest, ...data: unknown[]) {
  return createHmac('sha256', req.payload.secret)
    .update(canonicalJson(['ares-upload', req.user?.id, ...data]))
    .digest('hex')
}

function checkedToken(req: PayloadRequest, digest: string, mode: PlanUpdate = 'add-version') {
  return `${digest}.${sign(req, 'check', digest, mode)}`
}

function matchesToken(expected: string, given: unknown) {
  return (
    typeof given === 'string' &&
    expected.length === given.length &&
    Buffer.byteLength(given) === expected.length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(given))
  )
}

function readChoices(field: FormDataEntryValue | null): UploadChoices {
  const invalid = () => new APIError('Check the choices for these files.', 400)
  if (field === null) return { destinations: {}, replace: [], replaceAll: false }
  if (typeof field !== 'string' || field.length > 1_000_000) throw invalid()
  const raw: unknown = JSON.parse(field)
  if (!isObject(raw)) throw invalid()
  const { taxonomy, destinations, replace, replaceAll, planUpdate } = raw
  if (
    !isObject(destinations) ||
    !Array.isArray(replace) ||
    typeof replaceAll !== 'boolean' ||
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

export const uploadAresFilesEndpoint: Endpoint = {
  path: '/ares-upload',
  method: 'post',
  handler: async (req) => {
    if (!req.user) {
      logRejectedSignIn(req)
      throw new APIError(
        'Your sign-in was not accepted for this upload. Sign out, sign in again, and retry.',
        401,
      )
    }
    if (!canImportDecks(req.user))
      throw new APIError('Only administrators can upload these files.', 403)
    assertDeclaredBodyWithin(req, MAX_ARES_REQUEST_BYTES, aresDirectTooLarge)
    const form = await req.formData?.().catch(() => null)
    if (!form) throw new APIError('Choose files or a folder to upload.', 400)
    const action = form.get('action') ?? 'check'
    const owner = Number(req.user.id)
    const staged = form.get('stagedZip')
    if (action === 'start-zip') {
      const id = await startStagedZip(owner, form.get('name'), Number(form.get('size')))
      return Response.json({ id })
    }
    if (action === 'zip-part') {
      const part = form.get('part')
      const offset = form.get('offset')
      if (!part || typeof part === 'string' || typeof offset !== 'string' || !/^\d+$/.test(offset))
        throw new APIError('The ZIP part could not be read.', 400)
      await appendStagedPart(owner, staged, Number(offset), part)
      return new Response(null, { status: 204 })
    }
    if (action === 'cancel-zip') {
      await cancelStagedZip(owner, staged)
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
    const token = form.get('checkToken')
    if (action === 'select') {
      // Sign the ticked choices against the check the browser is displaying. The import request
      // recomputes that check from the original files and current records before using this token.
      const digest = typeof token === 'string' ? token.split('.')[0] : ''
      if (
        !tokenPattern.test(digest) ||
        !matchesToken(checkedToken(req, digest, choices.planUpdate), token)
      )
        throw new APIError(stale, 409)
      return Response.json({ confirmToken: sign(req, 'confirm', token, choices) })
    }

    const confirmation = form.get('confirmToken')
    if (action === 'import') {
      if (
        typeof token !== 'string' ||
        !matchesToken(sign(req, 'confirm', token, choices), confirmation)
      )
        throw new APIError(stale, 409)
      const limited = await enforceUserRateLimit(req, 'upload')
      if (limited) return limited
    }

    const files = form.getAll('files').filter((file): file is File => typeof file !== 'string')
    if (files.reduce((total, file) => total + file.size, 0) > MAX_ARES_DIRECT_BYTES)
      throw new APIError(aresDirectTooLarge, 413)
    let upload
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
      upload =
        typeof staged === 'string'
          ? await withStagedZip(owner, staged, (file) => readAresUpload([file]))
          : await readAresUpload(files, paths)
    } catch (error) {
      if (error instanceof IngestError || error instanceof SyntaxError)
        throw new APIError(error.message, 400)
      throw error
    }
    const makeCheck = async () => {
      const result = await checkAresUpload(req, upload.inputs, upload.digest, choices)
      result.report.checkToken = checkedToken(req, result.report.checkToken, choices.planUpdate)
      const tokens = result.report.planUpdateCheckTokens
      if (tokens) {
        tokens.replace = checkedToken(req, tokens.replace, 'replace')
        tokens['add-version'] = checkedToken(req, tokens['add-version'], 'add-version')
      }
      return result
    }
    const checked = await makeCheck()
    const { report, ctx } = checked
    const rows = report.rows.filter(({ status }) => status !== 'info')
    // Every file was refused for the caller's permissions: the check and the import both say 403,
    // whichever rows the import names (a tick by id or "replace all").
    const forbidden =
      rows.length > 0 && rows.every(({ status, denied }) => status === 'refused' && denied)
    if (action === 'check') {
      return Response.json(report, {
        status: forbidden ? 403 : ctx.missingDestination && rows.length === 1 ? 404 : 200,
      })
    }
    if (!report.taxonomyDecided || !matchesToken(report.checkToken, token))
      throw new APIError(stale, 409)
    if (forbidden || report.rows.some((row) => row.denied && choices.replace.includes(row.id)))
      throw new APIError('You do not have permission to import that file.', 403)
    const selected = selectedRows(report.rows, choices)
    if (!selected.size) return Response.json({ ...report, imported: [] })

    if (includesReplacement(report.rows, selected)) {
      // The password is checked on the import request for these signed choices only. The select
      // token never carries password approval, and the same check must still pass under lock.
      await reauthenticateUpload(req, form.get('password'))
    }

    let siteAdmin: boolean
    let tx
    try {
      tx = await commitAresUpload(checked, selected, makeCheck, {
        before: async () => {
          await refreshCaller(req)
          if (!canImportDecks(req.user))
            throw new APIError('Only administrators can upload these files.', 403)
          siteAdmin = isSiteAdmin(req.user)
          if (choices.planUpdate === 'replace' && !siteAdmin)
            throw new APIError('Your upload permissions changed. Check the files again.', 403)
        },
        after: async (current) => {
          const caller = await refreshCaller(req)
          if (
            siteAdmin
              ? !isSiteAdmin(caller)
              : current.locks.grades.some((id) => !isSubjectAdminFor(caller, id))
          )
            throw new APIError('Your upload permissions changed. Check the files again.', 403)
        },
      })
    } catch (error) {
      if (error instanceof IngestError) throw new APIError(stale, 409)
      throw error
    }
    const messageWarnings = await sendReleaseMessages(req.payload, Number(req.user.id), tx.messages)
    return Response.json({
      ...report,
      imported: [...selected],
      messageWarnings,
      created: tx.created,
    })
  },
}
