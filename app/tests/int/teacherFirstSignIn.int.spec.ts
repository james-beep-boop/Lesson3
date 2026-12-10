import { sql } from '@payloadcms/db-postgres'
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { firstSignInEndpoint } from '@/endpoints/firstSignIn'
import { forgotPasswordQueuedEndpoint } from '@/endpoints/forgotPassword'
import { importTeachersEndpoint, newTeacherCodesEndpoint } from '@/endpoints/teacherImport'
import { listAwaitingApproval } from '@/lib/awaitingApproval'
import type {
  TeacherCode,
  TeacherCodeSheet,
  TeacherImportReport,
} from '@/lib/teacherSignInContract'
import { drizzleOf, rowsOf } from '../helpers/db'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
const address = (label: string) => `${MARK}${label}@lesson3.local`.toLowerCase()

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

async function upload(lines: string[]): Promise<TeacherImportReport> {
  const form = new FormData()
  form.set('file', new File([`First name,Last name,Email\n${lines.join('\n')}`], 'teachers.csv'))
  const source = new Request('http://lesson3.local', {
    method: 'POST',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    body: form,
  })
  const req = await createLocalReq(
    { user: fx.users.siteAdmin, req: { headers: source.headers, body: source.body } },
    fx.payload,
  )
  const response = await importTeachersEndpoint.handler(req)
  expect(response.status).toBe(200)
  return (await response.json()) as TeacherImportReport
}

async function imported(label: string): Promise<TeacherCode> {
  const { codes } = await upload([`${MARK}${label},Teacher,${address(label)}`])
  expect(codes).toHaveLength(1)
  return codes[0]
}

async function renew(...ids: number[]): Promise<TeacherCodeSheet> {
  const req = await createLocalReq(
    {
      user: fx.users.siteAdmin,
      req: {
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => ({ ids }),
      },
    },
    fx.payload,
  )
  const response = await newTeacherCodesEndpoint.handler(req)
  expect(response.status).toBe(200)
  return (await response.json()) as TeacherCodeSheet
}

async function signIn(teacher: TeacherCode, code = teacher.code, password = fx.password) {
  const req = await createLocalReq(
    {
      req: {
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => ({
          name: `${teacher.name} Corrected`,
          email: teacher.email.toUpperCase(),
          code,
          password,
        }),
      },
    },
    fx.payload,
  )
  return firstSignInEndpoint.handler(req)
}

const stored = async ({ id }: TeacherCode) =>
  rowsOf<Record<string, unknown>>(
    await drizzleOf(fx.payload).execute(sql`
    SELECT name, email, hash, salt, uid, origin_installation, _verified, _verificationtoken,
           first_sign_in_pending, first_sign_in_hash, first_sign_in_nonce,
           first_sign_in_expires_at, first_sign_in_attempts, reset_password_token
      FROM users WHERE id = ${id}
  `),
  )[0]

describe('teacher import and first sign-in', () => {
  it('answers password reset requests uniformly and queues no email for a pending teacher', async () => {
    const teacher = await imported('pending-reset')
    vi.stubEnv('SMTP_HOST', 'smtp.example.test')
    const queue = vi.spyOn(fx.payload.jobs, 'queue')
    try {
      async function requestReset(email: string) {
        const req = await createLocalReq({}, fx.payload)
        req.json = async () => ({ email })
        const response = await forgotPasswordQueuedEndpoint.handler(req)
        expect(response.status).toBe(200)
        return response.text()
      }

      const unknown = await requestReset(address('unknown-reset'))
      expect(await requestReset(` ${teacher.email.toUpperCase()} `)).toBe(unknown)
      expect(queue).not.toHaveBeenCalled()
      expect((await signIn(teacher)).status).toBe(200)
    } finally {
      queue.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('keeps imported teachers approved and skips confirmation email when emailed links are enabled', async () => {
    const before = await fx.payload.findGlobal({ slug: 'system-settings', depth: 0 })
    vi.stubEnv('SMTP_HOST', 'smtp.example.test')
    const queue = vi.spyOn(fx.payload.jobs, 'queue')
    const send = vi.spyOn(fx.payload.email, 'sendEmail')
    try {
      await fx.payload.updateGlobal({
        slug: 'system-settings',
        data: { features: { emailConfirmation: true } },
      })
      const teacher = await imported('emailed-mode')
      expect(await stored(teacher)).toMatchObject({
        _verified: true,
        _verificationtoken: null,
        first_sign_in_pending: true,
      })
      const req = await createLocalReq({ user: fx.users.siteAdmin }, fx.payload)
      const waiting = await listAwaitingApproval(req)
      expect(waiting.some(({ id }) => id === teacher.id)).toBe(false)
      expect(queue).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    } finally {
      queue.mockRestore()
      send.mockRestore()
      vi.unstubAllEnvs()
      await fx.payload.updateGlobal({
        slug: 'system-settings',
        data: { features: before.features },
      })
    }
  })

  it('adds valid rows, reports each rejection, and saves approved teachers with no password or email', async () => {
    const sendEmail = vi.spyOn(fx.payload.email, 'sendEmail')
    try {
      const report = await upload([
        `${MARK}Ada,Teacher,${address('ada')}`,
        `${MARK}Duplicate,Teacher,${address('ada').toUpperCase()}`,
        `${MARK}Known,Teacher,${fx.users.teacher.email}`,
        `${MARK}Bad,Teacher,broken@`,
        `${MARK}Incomplete,,${address('incomplete')}`,
        `${MARK}Wanjiku,Teacher,${address('wanjiku')}`,
      ])
      expect(report).toMatchObject({
        added: 2,
        notAdded: 4,
        rejected: [
          { line: 3, reason: 'This email appears twice in the file.' },
          { line: 4, reason: 'This email already has an account.' },
          { line: 5, reason: 'Email address is not valid.' },
          { line: 6, reason: 'First or last name is missing.' },
        ],
      })
      expect(sendEmail).not.toHaveBeenCalled()
      for (const code of report.codes) {
        const user = await stored(code)
        expect(user).toMatchObject({
          name: code.name,
          email: code.email,
          hash: null,
          salt: null,
          uid: expect.any(String),
          origin_installation: expect.any(String),
          _verified: true,
          _verificationtoken: null,
          first_sign_in_pending: true,
          reset_password_token: null,
        })
        expect(user.first_sign_in_hash).toMatch(/^[0-9a-f]{64}$/)
        expect(user.first_sign_in_hash).not.toContain(code.code)
        const doc = await fx.payload.findByID({ collection: 'users', id: code.id, depth: 0 })
        expect(doc.roles ?? []).toEqual([])
        expect(doc.assignments ?? []).toEqual([])
        expect(doc.firstSignInHash).toBeUndefined()
      }
      const rows = rowsOf(
        await drizzleOf(fx.payload).execute(sql`
        SELECT name FROM users WHERE email IN ('broken@', ${address('incomplete')}, ${address('ada')})
      `),
      )
      expect(rows).toEqual([{ name: `${MARK}Ada Teacher` }])
    } finally {
      sendEmail.mockRestore()
    }
  })

  it('uses the configured lifetime and refuses an expired code', async () => {
    const start = Date.now()
    const teacher = await imported('expires')
    const days = Number(process.env.SIGNIN_CODE_TTL_DAYS || 14)
    const storedExpiry = (await stored(teacher)).first_sign_in_expires_at
    const expiry =
      storedExpiry instanceof Date ? storedExpiry.getTime() : Date.parse(String(storedExpiry))
    expect(expiry - days * 86_400_000).toBeGreaterThanOrEqual(start)
    expect(expiry - days * 86_400_000).toBeLessThanOrEqual(Date.now())
    await drizzleOf(fx.payload).execute(sql`
      UPDATE users SET first_sign_in_expires_at = now() - interval '1 second' WHERE id = ${teacher.id}
    `)
    expect((await signIn(teacher)).status).toBe(400)
    expect((await stored(teacher)).hash).toBeNull()
  })

  it('caps attempts, invalidates old codes, and sets the password and session once', async () => {
    const teacher = await imported('once')
    const unused = await imported('unused')
    for (let i = 0; i < 5; i++) expect((await signIn(teacher, '0000-0000')).status).toBe(400)
    expect((await signIn(teacher)).status).toBe(400)
    expect(Number((await stored(teacher)).first_sign_in_attempts)).toBe(5)

    const replacement = (await renew(teacher.id)).codes[0]
    expect(replacement.code).not.toBe(teacher.code)
    expect((await signIn(teacher)).status).toBe(400)
    const valid = await signIn(replacement)
    expect(valid.status).toBe(200)
    expect(valid.headers.get('set-cookie')).toMatch(/HttpOnly/i)
    expect((await signIn(replacement)).status).toBe(400)
    expect((await renew(teacher.id, unused.id)).codes.map(({ id }) => id)).toEqual([unused.id])
    expect(await stored(teacher)).toMatchObject({
      name: `${teacher.name} Corrected`,
      hash: expect.any(String),
      first_sign_in_pending: false,
      first_sign_in_hash: null,
      first_sign_in_nonce: null,
      reset_password_token: null,
    })
    const login = await fx.payload.login({
      collection: 'users',
      data: { email: teacher.email, password: fx.password },
    })
    expect(login.user?.id).toBe(teacher.id)
  }, 15_000)

  it('rolls back the password, display name and code if Payload cannot save the session', async () => {
    const teacher = await imported('broken-session')
    const before = await stored(teacher)
    const original = fx.payload.db.updateOne.bind(fx.payload.db)
    const save = vi.spyOn(fx.payload.db, 'updateOne').mockImplementation(async (args) => {
      if (
        args.collection === 'users' &&
        Array.isArray(args.data.sessions) &&
        args.data.sessions.length > 0
      ) {
        throw new Error('Fixture session write failed')
      }
      return original(args)
    })
    try {
      await expect(signIn(teacher)).rejects.toThrow('Fixture session write failed')
    } finally {
      save.mockRestore()
    }
    expect(await stored(teacher)).toEqual(before)
    expect((await signIn(teacher)).status).toBe(200)
  })
})
