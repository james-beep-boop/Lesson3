import { sql } from '@payloadcms/db-postgres'
import { SAME_PASSWORD_ERROR } from '@/lib/initialPassword'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  FIRST_SIGN_IN_FAILURE,
  MAX_TEACHER_ROWS,
  type TeacherCode,
  type TeacherCodeSheet,
  type TeacherImportReport,
} from '@/lib/teacherSignInContract'
import { clearRateLimitBuckets, drizzleOf } from '../helpers/db'
import { MARK, setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'
import { inlineCell, teacherWorkbook } from '../helpers/teacherWorkbook'

let fx: RoleFixture
const tokens = new Map<RoleKey, string>()
const address = (label: string) => `${MARK}${label}@lesson3.local`.toLowerCase()
const auth = (role?: RoleKey): HeadersInit =>
  role ? { Authorization: `JWT ${tokens.get(role)}` } : {}

function upload(
  lines: string[],
  role?: RoleKey,
  fileName = 'teachers.csv',
  options?: { passwords: true; mustChangePassword?: boolean },
) {
  const header = 'First name,Last name,Email' + (options?.passwords ? ',Password' : '')
  return uploadFile(new File([[header, ...lines].join('\n')], fileName), role, options)
}

function uploadFile(
  file: File,
  role?: RoleKey,
  {
    mustChangePassword,
    requestedWith = true,
  }: { mustChangePassword?: boolean; requestedWith?: boolean } = {},
) {
  const form = new FormData()
  form.set('file', file)
  if (mustChangePassword) form.set('mustChangePassword', '1')
  const headers = new Headers(auth(role))
  if (requestedWith) headers.set('X-Requested-With', 'XMLHttpRequest')
  return fetch(url('/api/users/import-teachers'), {
    method: 'POST',
    headers,
    body: form,
  })
}

function renew(ids: number[], role?: RoleKey, skipMissing?: boolean) {
  return fetch(url('/api/users/new-sign-in-codes'), {
    method: 'POST',
    headers: { ...auth(role), 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ ids, skipMissing }),
  })
}

function redeem(
  email: string,
  code: string,
  name = `${MARK}Corrected name`,
  password = fx.password,
) {
  return fetch(url('/api/users/first-sign-in'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code, name, password }),
  })
}

async function importOne(label: string): Promise<TeacherCode> {
  const response = await upload([`${MARK}${label},Teacher,${address(label)}`], 'siteAdmin')
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const report = (await response.json()) as TeacherImportReport
  expect(report.added).toBe(1)
  expect(report.codes[0].code).toMatch(/^[2-9A-HJKMNP-TV-Z]{4}-[2-9A-HJKMNP-TV-Z]{4}$/)
  return report.codes[0]
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  await clearRateLimitBuckets(fx.payload, 'firstSignInClient:%')
  for (const role of Object.keys(fx.users) as RoleKey[]) {
    tokens.set(role, await login(fx.users[role].email, fx.password))
  }
})

afterAll(async () => {
  if (fx) await clearRateLimitBuckets(fx.payload, 'firstSignInClient:%')
  await fx?.teardown()
})

describe('teacher-account endpoints over HTTP', () => {
  it.each([
    ['signed out', undefined, 401],
    ['Teacher', 'teacher', 403],
    ['Teacher with editing access', 'editor', 403],
    ['Subject-grade administrator', 'subjectAdmin', 403],
  ] as const)('refuses %s on upload and replacement', async (_label, role, status) => {
    expect(
      (
        await upload(
          [`${MARK}Denied,Teacher,${address('denied')},start-pass`],
          role,
          'teachers.csv',
          { passwords: true },
        )
      ).status,
    ).toBe(status)
    expect((await renew([2_000_000_000], role)).status).toBe(status)
    expect((await renew([2_000_000_000], role, true)).status).toBe(status)
  })

  it('refuses a Site Administrator upload without X-Requested-With', async () => {
    const file = new File(
      [`${MARK}No header,Teacher,${address('missing-request-header')}`],
      'teachers.csv',
    )
    expect((await uploadFile(file, 'siteAdmin', { requestedWith: false })).status).toBe(403)
  })

  it('explains how to save an old Excel file', async () => {
    const file = new File(
      [new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])],
      'teachers.xls',
    )
    const response = await uploadFile(file, 'siteAdmin')
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      errors: [
        {
          message:
            'This is an old Excel file (.xls). Open it in Excel and choose Save As → Excel Workbook (.xlsx), then choose that file.',
        },
      ],
    })
  })

  it('adds both people in an Excel workbook', async () => {
    const emails = [address('excel-first'), address('excel-second')]
    const rows = emails.map((email, index) => {
      const line = index + 1
      return `<row r="${line}">${inlineCell(`A${line}`, `${MARK}Excel`)}${inlineCell(`B${line}`, 'Teacher')}${inlineCell(`C${line}`, email)}</row>`
    })
    const bytes = await teacherWorkbook(rows.join('')).generateAsync({ type: 'arraybuffer' })
    const response = await uploadFile(new File([bytes], 'teachers.xlsx'), 'siteAdmin')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      added: 2,
      withCodes: 2,
      notAdded: 0,
      codes: emails.map((email) => ({ email })),
    })
    const { docs } = await fx.payload.find({
      collection: 'users',
      where: { email: { in: emails } },
    })
    expect(docs).toHaveLength(2)
  })

  it('imports line 1 from a CSV without headings and reports an extra column by line', async () => {
    const email = address('csv-no-headings')
    const file = new File(
      [
        `${MARK}First,Teacher,${email}\n\n${MARK}Extra,Teacher,${address('csv-extra-column')},,Extra`,
      ],
      'teachers.csv',
    )
    const response = await uploadFile(file, 'siteAdmin')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      added: 1,
      notAdded: 1,
      codes: [{ email }],
      rejected: [
        {
          line: 3,
          reason: 'This row has more columns than First name, Last name, Email and Password.',
        },
      ],
    })
  })

  it('imports ready accounts alongside code accounts without echoing passwords', async () => {
    const ready = address('ready')
    const code = address('with-code')
    const invalid = address('short-password')
    const password = '  one-time ready pass  '
    const replacement = 'skip-this-password'
    const response = await upload(
      [
        `${MARK}Ready,Teacher,${ready},"${password}"`,
        `${MARK}Code,Teacher,${code},`,
        `${MARK}Short,Teacher,${invalid},shortpw`,
        `${MARK}Existing,Teacher,${fx.users.teacher.email},${replacement}`,
      ],
      'siteAdmin',
      'teachers.csv',
      { passwords: true },
    )
    expect(response.status).toBe(200)
    const wire = await response.text()
    for (const secret of [password.trim(), replacement, 'shortpw'])
      expect(wire).not.toContain(secret)
    expect(JSON.parse(wire)).toMatchObject({
      added: 2,
      ready: 1,
      withCodes: 1,
      notAdded: 2,
      rejected: [
        { line: 4, reason: 'Password must be at least 8 characters.' },
        { line: 5, reason: 'This email already has an account.' },
      ],
      codes: [{ email: code, code: expect.any(String) }],
    })
    expect(await login(ready, password)).toBeTruthy()
    expect(await login(fx.users.teacher.email, fx.password)).toBeTruthy()
    const { docs } = await fx.payload.find({
      collection: 'users',
      where: { email: { in: [ready, code, invalid] } },
    })
    expect(docs).toHaveLength(2)
    expect(docs.find(({ email }) => email === ready)).toMatchObject({
      firstSignInPending: false,
      mustChangePassword: false,
      _verified: true,
    })
    expect(docs.find(({ email }) => email === code)).toMatchObject({ firstSignInPending: true })
  })

  it('keeps a password-change session on Choose your password until a different password is saved', async () => {
    const email = address('must-change')
    const initial = 'initial school pass'
    const chosen = 'my own teacher pass'
    const endpoint = '/api/users/choose-password'
    const choose = (password: string, token?: string, confirmPassword = password) =>
      fetch(url(endpoint), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `JWT ${token}` } : {}),
        },
        body: JSON.stringify({ password, confirmPassword }),
      })

    expect((await choose(chosen)).status).toBe(401)
    expect((await choose(chosen, tokens.get('teacher'))).status).toBe(403)
    const response = await upload(
      [
        `${MARK}Change,Teacher,${email},${initial}`,
        `${MARK}Pending,Teacher,${address('pending-in-same-upload')},`,
      ],
      'siteAdmin',
      'teachers.csv',
      { passwords: true, mustChangePassword: true },
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ready: 1, withCodes: 1 })
    const { docs } = await fx.payload.find({
      collection: 'users',
      where: { email: { in: [email, address('pending-in-same-upload')] } },
    })
    const user = docs.find((doc) => doc.email === email)!
    expect(user.mustChangePassword).toBe(true)
    expect(
      docs.find(({ email }) => email === address('pending-in-same-upload'))?.mustChangePassword,
    ).toBe(false)

    const patch = (token: string | undefined, mustChangePassword: boolean, id: number) =>
      fetch(url(`/api/users/${id}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `JWT ${token}` },
        body: JSON.stringify({ mustChangePassword }),
      })
    const create = await fetch(url('/api/users'), {
      method: 'POST',
      headers: { ...auth('siteAdmin'), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `${MARK}Generic Create`,
        email: address('generic-create'),
        password: fx.password,
        mustChangePassword: true,
      }),
    })
    expect(create.status).toBe(201)
    expect(await create.json()).toMatchObject({ doc: { mustChangePassword: false } })

    expect((await patch(tokens.get('siteAdmin'), true, fx.users.teacher.id)).status).toBe(200)
    expect((await patch(tokens.get('siteAdmin'), false, user.id)).status).toBe(200)
    const readFlag = async (id: number) =>
      (await fx.payload.findByID({ collection: 'users', id, depth: 0 })).mustChangePassword
    expect(await readFlag(fx.users.teacher.id)).toBe(false)
    expect(await readFlag(user.id)).toBe(true)

    // Signing out is available before changing the password, and ends that session.
    const firstSession = await login(email, initial)
    expect(
      (
        await fetch(url('/api/users/logout'), {
          method: 'POST',
          headers: { Authorization: `JWT ${firstSession}` },
        })
      ).status,
    ).toBe(200)
    expect((await choose(chosen, firstSession)).status).toBe(401)
    const token = await login(email, initial)
    const headers = { Cookie: `payload-token=${token}`, 'Sec-Fetch-Site': 'same-origin' }
    for (const path of [
      '/',
      '/guide',
      '/what-i-teach',
      '/login',
      '/manage',
      '/admin/collections/lesson-plans',
      '/api/users/me',
      '/api/subjects',
    ]) {
      const result = await fetch(url(path), { headers, redirect: 'manual' })
      expect(result.status, path).toBe(307)
      expect(new URL(result.headers.get('location')!, url('/')).pathname).toBe('/choose-password')
    }
    expect(await (await fetch(url('/choose-password'), { headers })).text()).toContain(
      'Choose your password',
    )
    expect((await patch(token, false, user.id)).status).toBe(403)
    expect((await choose(chosen, token, `${chosen}!`)).status).toBe(400)
    const same = await choose(initial, token)
    expect(same.status).toBe(400)
    expect(await same.json()).toMatchObject({ errors: [{ message: SAME_PASSWORD_ERROR }] })
    expect(await readFlag(user.id)).toBe(true)
    expect((await choose(chosen, token)).status).toBe(200)
    expect(await readFlag(user.id)).toBe(false)
    expect((await fetch(url('/api/users/me'), { headers })).status).toBe(200)
    expect(await login(email, chosen)).toBeTruthy()
    await expect(login(email, initial)).rejects.toThrow('login failed (401)')
  })

  it('reports that a damaged Excel file is unreadable', async () => {
    const invalid = await upload(
      [`${MARK}Denied,Teacher,${address('denied')}`],
      'siteAdmin',
      'teachers.xlsx',
    )
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({
      errors: [
        {
          message:
            'Could not read this Excel file. Save it as an Excel Workbook (.xlsx) or CSV and try again.',
        },
      ],
    })
  })

  it('leaves a whole replacement request untouched for an unknown id', async () => {
    const original = await importOne('missing-id')
    expect((await renew([2_000_000_000], 'siteAdmin')).status).toBe(404)
    expect((await renew([original.id, 2_000_000_000], 'siteAdmin')).status).toBe(404)
    expect((await redeem(original.email, original.code)).status).toBe(200)
  })

  it('accepts a full sheet of large account ids and rejects an extra id', async () => {
    const ids = Array.from({ length: MAX_TEACHER_ROWS }, (_, index) => 2_147_483_647 - index)
    const response = await renew(ids, 'siteAdmin', true)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ codes: [] })
    expect((await renew([...ids, 1], 'siteAdmin', true)).status).toBe(400)
  })

  it('reissues codes for pending accounts when an upload report contains missing ids', async () => {
    const pending = await importOne('report-replacement')
    const missing = [2_000_000_000, 2_000_000_001]
    const renewed = await renew(
      [missing[0], pending.id, fx.users.teacher.id, missing[1]],
      'siteAdmin',
      true,
    )
    expect(renewed.status).toBe(200)
    const { codes } = (await renewed.json()) as TeacherCodeSheet
    expect(codes.map(({ id }) => id)).toEqual([pending.id])
    expect((await redeem(pending.email, pending.code)).status).toBe(400)
    expect((await redeem(pending.email, codes[0].code)).status).toBe(200)

    const empty = await renew(missing, 'siteAdmin', true)
    expect(empty.status).toBe(200)
    expect(await empty.json()).toMatchObject({ codes: [] })
  })

  it('sends the school address saved at the time the codes are made (issue 979)', async () => {
    // Saved here as if from another tab, after any Manage page loaded: the sheet must still use it.
    const setAddress = (schoolAddress: string | null) =>
      fx.payload.updateGlobal({
        slug: 'system-settings',
        data: { schoolAddress },
        overrideAccess: true,
      })
    try {
      await setAddress(null)
      expect(
        await upload([`${MARK}None,Teacher,${address('address-none')}`], 'siteAdmin').then((r) =>
          r.json(),
        ),
      ).toMatchObject({ schoolAddress: null })
      await setAddress('http://ares.local:3001')
      const uploaded = await upload(
        [`${MARK}Saved,Teacher,${address('address-saved')}`],
        'siteAdmin',
      )
      const report = (await uploaded.json()) as TeacherImportReport
      expect(report.schoolAddress).toBe('http://ares.local:3001')
      await setAddress('http://10.42.0.1:3001')
      const renewed = await renew([report.codes[0].id], 'siteAdmin')
      expect(await renewed.json()).toMatchObject({ schoolAddress: 'http://10.42.0.1:3001' })
    } finally {
      await setAddress(null)
    }
  })

  it('refuses plain browser form submissions and keeps the code available', async () => {
    const teacher = await importOne('plain-form')
    const plain = await fetch(url('/api/users/first-sign-in'), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({
        name: teacher.name,
        email: teacher.email,
        code: teacher.code,
        password: fx.password,
      }),
    })
    expect(plain.status).toBe(400)
    expect(plain.headers.get('set-cookie')).toBeNull()
    expect((await redeem(teacher.email, teacher.code)).status).toBe(200)
  })

  it('returns a duplicate report when two uploads contain the same address', async () => {
    const csv = [`${MARK}Concurrent,Teacher,${address('duplicate-race')}`]
    const reports = await Promise.all(
      [upload(csv, 'siteAdmin'), upload(csv, 'siteAdmin')].map(async (pending) => {
        const response = await pending
        expect(response.status).toBe(200)
        return (await response.json()) as TeacherImportReport
      }),
    )
    expect(reports.map(({ added }) => added).sort()).toEqual([0, 1])
    expect(reports.find(({ notAdded }) => notAdded)?.rejected).toEqual([
      { line: 2, reason: 'This email already has an account.' },
    ])
  })

  it('replaces pending codes, signs in with a session cookie, and reports signed-in status', async () => {
    const teacher = await importOne('session')
    const pendingList = await fetch(
      url(`/api/users/search?q=${encodeURIComponent(teacher.email)}`),
      {
        headers: auth('siteAdmin'),
      },
    )
    expect(pendingList.status).toBe(200)
    expect((await pendingList.json()).docs).toMatchObject([
      { id: teacher.id, firstSignInPending: true },
    ])
    const response = await renew([teacher.id, fx.users.teacher.id], 'siteAdmin')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const sheet = (await response.json()) as TeacherCodeSheet
    expect(sheet.codes).toHaveLength(1)
    expect(sheet.codes[0].code).not.toBe(teacher.code)
    expect((await redeem(teacher.email, teacher.code)).status).toBe(400)
    const name = `${MARK}Correct Name`
    const signedIn = await redeem(teacher.email, sheet.codes[0].code, name)
    expect(signedIn.status).toBe(200)
    expect(signedIn.headers.get('cache-control')).toBe('no-store')
    expect(await signedIn.json()).toEqual({ ok: true })
    const cookie = signedIn.headers.get('set-cookie')?.split(';')[0]
    expect(cookie).toMatch(/^payload-token=/)
    const me = await fetch(url('/api/users/me'), { headers: { Cookie: String(cookie) } })
    expect((await me.json()).user).toMatchObject({ id: teacher.id, name })
    expect(await login(teacher.email, fx.password)).toBeTruthy()
    const list = await fetch(url(`/api/users/search?q=${encodeURIComponent(teacher.email)}`), {
      headers: auth('siteAdmin'),
    })
    expect((await list.json()).docs).toMatchObject([{ id: teacher.id, firstSignInPending: false }])
    expect(
      ((await (await renew([teacher.id], 'siteAdmin')).json()) as TeacherCodeSheet).codes,
    ).toEqual([])
  })

  it('admits simultaneous first sign-ins for two teachers on the same network', async () => {
    const first = await importOne('shared-network-first')
    const second = await importOne('shared-network-second')
    const responses = await Promise.all([
      redeem(first.email, first.code),
      redeem(second.email, second.code),
    ])
    for (const response of responses) {
      expect(response.status).toBe(200)
      expect(response.headers.get('set-cookie')).toMatch(/^payload-token=/)
    }
  })

  it('returns the same failure and timing floor for unknown, wrong, expired, used, exhausted and disabled codes', async () => {
    const expired = await importOne('expired')
    const used = await importOne('used')
    const exhausted = await importOne('exhausted')
    const disabled = await importOne('disabled')
    const pending = await importOne('pending')
    expect((await redeem(used.email, used.code)).status).toBe(200)
    const db = drizzleOf(fx.payload)
    await db.execute(
      sql`UPDATE users SET first_sign_in_expires_at = now() - interval '1 second' WHERE id = ${expired.id}`,
    )
    await db.execute(sql`UPDATE users SET sign_in_disabled = true WHERE id = ${disabled.id}`)
    for (let i = 0; i < 5; i++)
      expect((await redeem(exhausted.email, '0000-0000')).status).toBe(400)

    const cases: [string, string][] = [
      [address('unknown'), pending.code],
      [pending.email, '0000-0000'],
      [expired.email, expired.code],
      [used.email, used.code],
      [exhausted.email, exhausted.code],
      [disabled.email, disabled.code],
      [fx.users.teacher.email, pending.code],
    ]
    const floor = Number(process.env.RESET_CODE_RESPONSE_FLOOR_MS || 400)
    for (const [email, code] of cases) {
      const start = Date.now()
      const denied = await redeem(email, code)
      expect(denied.status).toBe(400)
      expect(await denied.text()).toBe(
        JSON.stringify({ errors: [{ message: FIRST_SIGN_IN_FAILURE }] }),
      )
      expect(denied.headers.get('cache-control')).toBe('no-store')
      expect(denied.headers.get('set-cookie')).toBeNull()
      expect(Date.now() - start).toBeGreaterThanOrEqual(floor - 20)
    }
  })

  it('keeps onboarding fields system-owned and refuses a posted code on an elevated account', async () => {
    const teacher = await importOne('elevated')
    const edited = await fetch(url(`/api/users/${teacher.id}`), {
      method: 'PATCH',
      headers: { ...auth('siteAdmin'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstSignInPending: false, firstSignInHash: 'forged' }),
    })
    expect(edited.status).toBe(200)
    const { doc } = await edited.json()
    expect(doc).toMatchObject({ firstSignInPending: true })
    expect(doc.firstSignInHash).toBeUndefined()
    const resetLink = await fetch(url(`/api/users/${teacher.id}/reveal-reset-link`), {
      method: 'POST',
      headers: { ...auth('siteAdmin'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedUpdatedAt: doc.updatedAt }),
    })
    expect(resetLink.status).toBe(409)
    const elevated = await fetch(url(`/api/users/${teacher.id}`), {
      method: 'PATCH',
      headers: { ...auth('siteAdmin'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ roles: ['siteAdmin'] }),
    })
    expect(elevated.status).toBe(409)
    // A malformed legacy row must still fail closed if it carries an elevated grant.
    await drizzleOf(fx.payload).execute(sql`
      INSERT INTO users_roles ("order", parent_id, value) VALUES (1, ${teacher.id}, 'siteAdmin')
    `)
    expect((await redeem(teacher.email, teacher.code)).status).toBe(400)
    expect(
      ((await (await renew([teacher.id], 'siteAdmin')).json()) as TeacherCodeSheet).codes,
    ).toEqual([])
  })
})
