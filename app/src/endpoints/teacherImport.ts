import { sql } from '@payloadcms/db-postgres'
import { randomUUID } from 'node:crypto'
import { APIError, type Endpoint, type PayloadRequest } from 'payload'
import { email as validateEmail } from 'payload/shared'

import { takeAdminCountLock } from '../hooks/userRoles'
import { requireInstallationId } from '../lib/identity/installationId'
import { WRITE_PASSWORD_CHANGE_FLAG } from '../lib/initialPassword'
import { readSchoolAddress } from '../lib/systemFlags'
import { parseTeacherCsv, TeacherCsvError, teacherPasswordRejection } from '../lib/teacherCsv'
import {
  issueTeacherCode,
  newTeacherCodeExpiry,
  teacherSignInTransaction,
} from '../lib/teacherSignIn'
import {
  MAX_TEACHER_CSV_BYTES,
  MAX_TEACHER_NAME_LENGTH,
  MAX_TEACHER_ROWS,
  type RejectedTeacherRow,
  type TeacherCode,
  type TeacherCodeSheet,
  type TeacherImportReport,
} from '../lib/teacherSignInContract'
import { lockRows, rowsOf, sqlIdList, takeAdvisoryLock, txDb } from '../lib/txDb'
import {
  assertDeclaredBodyWithin,
  assertSiteAdmin,
  hasJsonContentType,
  json,
  readJsonBody,
  reassertSiteAdmin,
} from './respond'

const NO_STORE = { 'Cache-Control': 'no-store' }
const MAX_UPLOAD_BYTES = MAX_TEACHER_CSV_BYTES + 16 * 1024
// 500 Postgres integer IDs take at most 5.5 kB in compact JSON.
const MAX_NEW_CODES_BODY_BYTES = 16 * 1024
const TOO_LARGE = 'Use a CSV file smaller than 1 MB.'

async function readCsv(req: PayloadRequest) {
  assertDeclaredBodyWithin(req, MAX_UPLOAD_BYTES, TOO_LARGE)
  const contentType = req.headers.get('content-type')
  if (!contentType?.startsWith('multipart/form-data') || !req.body) {
    throw new APIError('Choose a CSV file.', 400)
  }

  // Enforce the actual size even when the client sends a chunked body.
  let size = 0
  const reader = req.body.getReader()
  const chunks: Buffer[] = []
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > MAX_UPLOAD_BYTES) {
        void reader.cancel().catch(() => {})
        throw new APIError(TOO_LARGE, 413)
      }
      chunks.push(Buffer.from(chunk.value))
    }
  } finally {
    reader.releaseLock()
  }
  const form = await new Response(Buffer.concat(chunks), {
    headers: { 'Content-Type': contentType },
  })
    .formData()
    .catch(() => null)
  const file = form?.get('file')
  if (!file || typeof file === 'string' || !file.name.toLowerCase().endsWith('.csv')) {
    throw new APIError('Choose a CSV file.', 400)
  }
  if (file.size > MAX_TEACHER_CSV_BYTES) throw new APIError(TOO_LARGE, 413)
  try {
    return {
      csv: new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()),
      mustChangePassword: form?.get('mustChangePassword') === '1',
    }
  } catch {
    throw new APIError('Save the file as CSV UTF-8 and try again.', 400)
  }
}

export const importTeachersEndpoint: Endpoint = {
  path: '/import-teachers',
  method: 'post',
  handler: async (req) => {
    assertSiteAdmin(req)
    // The custom header requires a preflight on a different origin, including a same-site
    // origin that could otherwise submit a multipart form with the administrator's cookie.
    if (req.headers.get('X-Requested-With') !== 'XMLHttpRequest') {
      throw new APIError('Open Manage to upload the file.', 403)
    }
    const { csv, mustChangePassword } = await readCsv(req)
    let teachers
    try {
      teachers = parseTeacherCsv(csv)
    } catch (error) {
      if (error instanceof TeacherCsvError) throw new APIError(error.message, 400)
      throw error
    }

    const candidates: { line: number; name: string; email: string; password: string }[] = []
    const rejected: RejectedTeacherRow[] = []
    const seen = new Set<string>()
    for (const row of teachers) {
      const name = `${row.firstName} ${row.lastName}`
      let reason = ''
      if (!row.firstName || !row.lastName) reason = 'First or last name is missing.'
      else if (name.length > MAX_TEACHER_NAME_LENGTH || name.includes('\0')) {
        reason = 'Use a shorter name with ordinary text.'
      } else if (
        row.email.length > 254 ||
        validateEmail(row.email, { req, required: true } as Parameters<typeof validateEmail>[1]) !==
          true
      )
        reason = 'Email address is not valid.'
      else if (row.extraCells) reason = 'This row has more columns than the headings.'
      else if (seen.has(row.email)) reason = 'This email appears twice in the file.'
      else reason = teacherPasswordRejection(row.password)
      if (reason) rejected.push({ line: row.line, reason })
      else {
        seen.add(row.email)
        candidates.push({ line: row.line, name, email: row.email, password: row.password })
      }
    }

    const report = await teacherSignInTransaction(req, async (): Promise<TeacherImportReport> => {
      // Native registration takes firstRegister. Hold it across the duplicate check and create,
      // and before adminCount, the order used by Payload's first-user registration.
      if (candidates.some(({ password }) => password)) await takeAdvisoryLock(req, 'firstRegister')
      await takeAdminCountLock(req)
      if (req.headers.get('X-School-Setup') === '1') await takeAdvisoryLock(req, 'systemSettings')
      await reassertSiteAdmin(req)
      const db = await txDb(req, { requireTransaction: true })
      const origin = candidates.some(({ password }) => !password)
        ? await requireInstallationId(req)
        : null
      const expiresAt = newTeacherCodeExpiry()
      const codes: TeacherCode[] = []

      let ready = 0

      for (const { line, name, email, password } of candidates) {
        if (password) {
          const [existing] = rowsOf(
            await db.execute(sql`SELECT id FROM users WHERE lower(email) = ${email} LIMIT 1`),
          )
          if (existing) {
            rejected.push({ line, reason: 'This email already has an account.' })
            continue
          }
          try {
            await req.payload.create({
              collection: 'users',
              depth: 0,
              disableVerificationEmail: true,
              overrideAccess: true,
              req,
              context: { [WRITE_PASSWORD_CHANGE_FLAG]: mustChangePassword },
              data: { name, email, password, _verified: true, firstSignInPending: false },
            })
          } catch {
            // Payload errors can contain input data. Keep credentials out of the response and log.
            throw new APIError('Could not add people. Try again.', 500)
          }
          ready++
          continue
        }
        // Payload's native create requires a password and mints a verification token. This
        // narrow insert gives an approved Teacher neither credential, and stamps both identity
        // fields that native create would stamp. The unique email index handles concurrent signup.
        const [inserted] = rowsOf(
          await db.execute(sql`
          INSERT INTO users (name, email, uid, origin_installation, _verified, first_sign_in_pending)
          SELECT ${name}, ${email}, ${randomUUID()}, ${origin}, true, true
          WHERE NOT EXISTS (SELECT FROM users WHERE lower(users.email) = ${email})
          ON CONFLICT (email) DO NOTHING
          RETURNING id
        `),
        )
        if (!inserted) {
          rejected.push({ line, reason: 'This email already has an account.' })
          continue
        }
        codes.push(
          await issueTeacherCode(
            db,
            req.payload.secret,
            { id: Number(inserted.id), name, email },
            expiresAt,
          ),
        )
      }

      const added = ready + codes.length
      if (added && req.headers.get('X-School-Setup') === '1') {
        const settings = await req.payload.findGlobal({ slug: 'system-settings', depth: 0, req })
        await req.payload.updateGlobal({
          slug: 'system-settings',
          data: { setupTeachersAdded: (settings.setupTeachersAdded ?? 0) + added },
          req,
          overrideAccess: true,
        })
      }
      rejected.sort((a, b) => a.line - b.line)
      return {
        added,
        ready,
        withCodes: codes.length,
        notAdded: rejected.length,
        rejected,
        codes,
        expiresAt,
        schoolAddress: await readSchoolAddress(req),
      }
    })
    return json(report, 200, NO_STORE)
  },
}

export const newTeacherCodesEndpoint: Endpoint = {
  path: '/new-sign-in-codes',
  method: 'post',
  handler: async (req) => {
    assertSiteAdmin(req)
    if (!hasJsonContentType(req.headers)) {
      throw new APIError('Open Manage to make new sign-in codes.', 400)
    }
    const body = await readJsonBody<{ ids?: unknown; skipMissing?: unknown }>(
      req,
      MAX_NEW_CODES_BODY_BYTES,
    )
    if (
      !Array.isArray(body?.ids) ||
      !body.ids.length ||
      body.ids.length > MAX_TEACHER_ROWS ||
      body.ids.some((id) => !Number.isSafeInteger(id) || id <= 0)
    ) {
      throw new APIError('Choose up to 500 accounts.', 400)
    }
    const ids = [...new Set<number>(body.ids)]
    if (ids.some((id) => id > 2_147_483_647)) {
      throw new APIError('An account could not be found.', 404)
    }

    const sheet = await teacherSignInTransaction(req, async (): Promise<TeacherCodeSheet> => {
      await takeAdminCountLock(req)
      await lockRows(req, 'users', ids)
      await reassertSiteAdmin(req)
      const db = await txDb(req, { requireTransaction: true })
      const rows = rowsOf(
        await db.execute(sql`
        SELECT id, name, email, first_sign_in_hash, first_sign_in_nonce,
          (first_sign_in_pending IS TRUE AND _verified IS TRUE AND sign_in_disabled IS NOT TRUE
            AND NOT EXISTS (SELECT FROM users_roles WHERE parent_id = users.id)
            AND NOT EXISTS (SELECT FROM users_assignments WHERE _parent_id = users.id)) AS eligible
        FROM users WHERE id IN (${sqlIdList(ids)})
      `),
      )
      // An upload report can outlive an account that was on it.
      if (body.skipMissing !== true && rows.length !== ids.length) {
        throw new APIError('An account could not be found.', 404)
      }

      const byId = new Map(rows.map((row) => [Number(row.id), row]))
      const expiresAt = newTeacherCodeExpiry()
      const codes: TeacherCode[] = []
      for (const id of ids) {
        const row = byId.get(id)
        if (!row?.eligible) continue
        const previous =
          typeof row.first_sign_in_hash === 'string' && typeof row.first_sign_in_nonce === 'string'
            ? { hash: row.first_sign_in_hash, nonce: row.first_sign_in_nonce }
            : undefined
        codes.push(
          await issueTeacherCode(
            db,
            req.payload.secret,
            {
              id,
              name: String(row.name),
              email: String(row.email),
            },
            expiresAt,
            previous,
          ),
        )
      }
      return { codes, expiresAt, schoolAddress: await readSchoolAddress(req) }
    })
    return json(sheet, 200, NO_STORE)
  },
}
