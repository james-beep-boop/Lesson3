/**
 * Issue 982: a sign-in code also works as a one-time temporary password on the ordinary sign-in
 * page. `POST /api/users/login` with an email and a valid code starts no session and answers with
 * the name on the account; the page then redeems the code through `POST /api/users/first-sign-in`.
 * Every refusal must be the wrong-password answer, with the same status, body and timing floor.
 */
import { createHash } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { positiveIntEnv } from '../../src/lib/env'
import {
  CODE_AS_PASSWORD,
  type TeacherCode,
  type TeacherImportReport,
} from '@/lib/teacherSignInContract'
import { clearRateLimitBuckets, drizzleOf, rateLimitWindowStart } from '../helpers/db'
import { MARK, createUserVerified, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

// A synthetic client, as in loginProtection.http.spec.ts, so these tests own their login budget.
const CLIENT = '198.18.0.21'
const clientKey = createHash('sha256').update(CLIENT).digest('hex')
const loginWindowMs = positiveIntEnv('RATE_LIMIT_LOGIN_WINDOW_MS', 3_600_000)
const LOGIN_MAX = positiveIntEnv('RATE_LIMIT_LOGIN_MAX', 20)
const FLOOR = positiveIntEnv('RESET_CODE_RESPONSE_FLOOR_MS', 400)
const TOLERANCE = 20 // timer granularity and scheduling slop
const NEW_PASSWORD = `${MARK}own-password`

let fx: RoleFixture
let adminToken = ''
const address = (label: string) => `${MARK}code-${label}@lesson3.local`.toLowerCase()

const signIn = (email: string, password: string) =>
  fetch(url('/api/users/login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': CLIENT },
    body: JSON.stringify({ email, password }),
  })

const redeem = (
  email: string,
  code: string,
  name = `${MARK}Chosen Name`,
  password = NEW_PASSWORD,
) =>
  fetch(url('/api/users/first-sign-in'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code, name, password }),
  })

async function importOne(label: string): Promise<TeacherCode> {
  const form = new FormData()
  form.set(
    'file',
    new File([`First name,Last name,Email\n${MARK}${label},Teacher,${address(label)}`], 't.csv'),
  )
  const response = await fetch(url('/api/users/import-teachers'), {
    method: 'POST',
    headers: { Authorization: `JWT ${adminToken}`, 'X-Requested-With': 'XMLHttpRequest' },
    body: form,
  })
  expect(response.status).toBe(200)
  const report = (await response.json()) as TeacherImportReport
  expect(report.added).toBe(1)
  return report.codes[0]
}

const attempts = async (id: number): Promise<number> => {
  const { rows } = (await drizzleOf(fx.payload).execute(
    sql`SELECT first_sign_in_attempts AS n FROM users WHERE id = ${id}`,
  )) as { rows: { n: number }[] }
  return Number(rows[0].n)
}

const timed = async (email: string, password: string) => {
  const start = Date.now()
  const response = await signIn(email, password)
  return { response, ms: Date.now() - start, text: await response.text() }
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  adminToken = await login(fx.users.siteAdmin.email, fx.password)
})
afterAll(async () => {
  if (fx) {
    await clearRateLimitBuckets(fx.payload, `loginClient:${clientKey}`)
    await clearRateLimitBuckets(fx.payload, `login:${clientKey}:%`)
    await clearRateLimitBuckets(fx.payload, 'firstSignInClient:%')
  }
  await fx?.teardown()
})
beforeEach(async () => {
  await clearRateLimitBuckets(fx.payload, `loginClient:${clientKey}`)
  await clearRateLimitBuckets(fx.payload, `login:${clientKey}:%`)
  await clearRateLimitBuckets(fx.payload, 'firstSignInClient:%')
})

describe('sign-in code as a one-time temporary password on /api/users/login', () => {
  it.each([
    ['as printed', 'printed', (code: string) => code],
    [
      'in lower case without the dash',
      'lower',
      (code: string) => code.replace('-', '').toLowerCase(),
    ],
  ])(
    'a valid code %s starts no session, then first sign-in redeems it once',
    async (_label, key, shape) => {
      const teacher = await importOne(`valid-${key}`)
      const checked = await signIn(teacher.email, shape(teacher.code))
      expect(checked.status).toBe(200)
      expect(checked.headers.get('set-cookie')).toBeNull()
      expect(checked.headers.get('cache-control')).toBe('no-store')
      expect(await checked.json()).toEqual({ firstSignIn: { name: teacher.name } })
      // A correct code gives its try back, so a teacher who mistyped it still has five.
      expect(await attempts(teacher.id)).toBe(0)

      const signedIn = await redeem(teacher.email, shape(teacher.code))
      expect(signedIn.status).toBe(200)
      const cookie = signedIn.headers.get('set-cookie')?.split(';')[0]
      expect(cookie).toMatch(/^payload-token=/)
      const me = await fetch(url('/api/users/me'), { headers: { Cookie: String(cookie) } })
      expect((await me.json()).user).toMatchObject({ id: teacher.id, name: `${MARK}Chosen Name` })

      // Used up on both pages; the chosen password signs in.
      const again = await signIn(teacher.email, teacher.code)
      expect(again.status).toBe(401)
      expect(again.headers.get('set-cookie')).toBeNull()
      expect((await redeem(teacher.email, teacher.code)).status).toBe(400)
      const withPassword = await signIn(teacher.email, NEW_PASSWORD)
      expect(withPassword.status).toBe(200)
      expect(withPassword.headers.get('set-cookie')).toContain('payload-token=')
    },
  )

  it('keeps the code usable after a teacher mistyped it four times', async () => {
    const teacher = await importOne('mistyped')
    for (let i = 0; i < 4; i++) expect((await signIn(teacher.email, '2222-2222')).status).toBe(401)
    expect((await signIn(teacher.email, teacher.code)).status).toBe(200)
    expect(await attempts(teacher.id)).toBe(4)
    expect((await redeem(teacher.email, teacher.code)).status).toBe(200)
  }, 30_000)

  it('refuses the code itself as the new password, in any shape, on both pages', async () => {
    const teacher = await importOne('code-as-password')
    const bare = teacher.code.replace('-', '')
    const shapes = [
      teacher.code,
      teacher.code.toLowerCase(),
      bare,
      bare.toLowerCase(),
      `${bare.slice(0, 4)} ${bare.slice(4)}`,
    ]
    expect((await signIn(teacher.email, teacher.code)).status).toBe(200)
    for (const password of shapes) {
      // Whichever shape of the code was typed as the code, too.
      for (const code of [teacher.code, bare.toLowerCase()]) {
        const refused = await redeem(teacher.email, code, undefined, password)
        expect(refused.status, `${password} / ${code}`).toBe(400)
        expect(await refused.json()).toEqual({ errors: [{ message: CODE_AS_PASSWORD }] })
        expect(refused.headers.get('set-cookie')).toBeNull()
      }
    }
    // Refused before the code was checked: no try spent, and the code still works.
    expect(await attempts(teacher.id)).toBe(0)
    expect((await redeem(teacher.email, teacher.code)).status).toBe(200)
    expect((await signIn(teacher.email, teacher.code)).status).toBe(401)
  }, 60_000)

  it('rolls back the charge when the refund of a correct code fails, so the code stays usable', async () => {
    const teacher = await importOne('refund-fails')
    for (let i = 0; i < 4; i++) expect((await signIn(teacher.email, '2222-2222')).status).toBe(401)
    expect(await attempts(teacher.id)).toBe(4)
    // A fault in the refund write only, scoped to this row (as saveAsNewRecovery.http.spec.ts does).
    const db = drizzleOf(fx.payload)
    if (!Number.isSafeInteger(teacher.id)) throw new Error(`bad user id ${teacher.id}`)
    const dropFault = async () => {
      await db.execute(sql`DROP TRIGGER IF EXISTS lesson3_code_refund_fails_trg ON users`)
      await db.execute(sql`DROP FUNCTION IF EXISTS lesson3_code_refund_fails()`)
    }
    await dropFault() // an interrupted earlier run would otherwise fail the CREATE
    await db.execute(
      sql.raw(`
        CREATE FUNCTION lesson3_code_refund_fails() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'lesson3-test: simulated failure of the refund';
        END;
        $$ LANGUAGE plpgsql
      `),
    )
    await db.execute(
      sql.raw(`
        CREATE TRIGGER lesson3_code_refund_fails_trg
          BEFORE UPDATE ON users
          FOR EACH ROW
          WHEN (OLD.id = ${teacher.id}
                AND NEW.first_sign_in_attempts < OLD.first_sign_in_attempts)
          EXECUTE FUNCTION lesson3_code_refund_fails()
      `),
    )
    try {
      const failed = await signIn(teacher.email, teacher.code)
      expect(failed.status).toBe(500)
      expect(failed.headers.get('set-cookie')).toBeNull()
    } finally {
      await dropFault()
    }
    // The fifth try was not spent: the code still works on the sign-in page, then redeems.
    expect(await attempts(teacher.id)).toBe(4)
    expect((await signIn(teacher.email, teacher.code)).status).toBe(200)
    expect(await attempts(teacher.id)).toBe(4)
    expect((await redeem(teacher.email, teacher.code)).status).toBe(200)
  }, 60_000)

  it('gives every refused code the wrong-password status, body and timing floor', async () => {
    const wrong = await importOne('wrong')
    const expired = await importOne('expired')
    const used = await importOne('used')
    const other = await importOne('other')
    const editing = await importOne('editing')
    const admin = await importOne('admin')
    const disabled = await importOne('disabled')
    expect((await redeem(used.email, used.code)).status).toBe(200)
    const db = drizzleOf(fx.payload)
    await db.execute(
      sql`UPDATE users SET first_sign_in_expires_at = now() - interval '1 second' WHERE id = ${expired.id}`,
    )
    await db.execute(sql`UPDATE users SET sign_in_disabled = true WHERE id = ${disabled.id}`)
    // Grants a pending account cannot normally get (guardPendingTeacherGrants), written below the
    // hooks: a code must still never open an account that has access.
    await db.execute(sql`
      INSERT INTO users_assignments (_order, _parent_id, id, subject_grade_id, role)
      VALUES (1, ${editing.id}, ${`${MARK}code-editing`}, ${fx.subjectGrade.id}, 'editor')
    `)
    await db.execute(sql`
      INSERT INTO users_roles ("order", parent_id, value) VALUES (1, ${admin.id}, 'siteAdmin')
    `)

    const baseline = await timed(fx.users.teacher.email, 'wrong-password')
    expect(baseline.response.status).toBe(401)
    // ⚑ One floor for every refused pair, measured from before the password check: a plain wrong
    // password for an unknown email (no password hashing at all) waits as long as a refused code.
    expect(baseline.ms).toBeGreaterThanOrEqual(FLOOR - TOLERANCE)
    const unknown = await timed(address('nobody-plain'), 'wrong-password')
    expect(unknown.text).toBe(baseline.text)
    expect(unknown.ms).toBeGreaterThanOrEqual(FLOOR - TOLERANCE)
    const cases: [string, string, string][] = [
      ['wrong code', wrong.email, '2222-2222'],
      ['expired code', expired.email, expired.code],
      ['used code', used.email, used.code],
      ["another person's code", wrong.email, other.code],
      ['code for an account with editing access', editing.email, editing.code],
      ['code for a Site administrator', admin.email, admin.code],
      ['code for a disabled account', disabled.email, disabled.code],
      ['code for an email with no account', address('nobody'), other.code],
      ['code against a signed-up Teacher', fx.users.teacher.email, other.code],
    ]
    for (const [label, email, code] of cases) {
      // The same email with a password that is not shaped like a code: Payload's own refusal.
      const plain = await timed(email, 'wrong-password')
      const refused = await timed(email, code)
      expect(refused.response.status, label).toBe(401)
      expect(refused.text, label).toBe(baseline.text)
      expect(plain.text, label).toBe(baseline.text)
      expect(refused.response.headers.get('set-cookie'), label).toBeNull()
      // ⚑ The floor is what hides which branch ran, so both answers wait for it. This asserts the
      // floor rather than comparing the two samples, as the forgot-password timing test does:
      // a comparison on shared CI hardware is noise, while a missing floor fails here every time.
      expect(refused.ms, label).toBeGreaterThanOrEqual(FLOOR - TOLERANCE)
      expect(plain.ms, label).toBeGreaterThanOrEqual(FLOOR - TOLERANCE)
    }
    // None of these was opened, and the code of the editing account is still unredeemable.
    expect((await redeem(other.email, other.code)).status).toBe(200)
    expect((await redeem(editing.email, editing.code)).status).toBe(400)
  }, 90_000)

  it('counts wrong codes against the same login budget as wrong passwords', async () => {
    const teacher = await importOne('budget-codes')
    await rateLimitWindowStart(loginWindowMs, 60_000)
    for (let i = 0; i < LOGIN_MAX; i++) {
      const password = i % 2 ? '2222-2222' : 'wrong-password'
      expect((await signIn(teacher.email, password)).status, `attempt ${i + 1}`).toBe(401)
    }
    expect((await signIn(teacher.email, '3333-3333')).status).toBe(429)
  }, 90_000)

  it('refuses a code once the login budget is spent, without checking or charging it', async () => {
    const teacher = await importOne('budget-spent')
    await rateLimitWindowStart(loginWindowMs, 60_000)
    for (let i = 0; i < LOGIN_MAX; i++) {
      expect((await signIn(teacher.email, 'wrong-password')).status).toBe(401)
    }
    const limited = await signIn(teacher.email, teacher.code)
    expect(limited.status).toBe(429)
    expect(limited.headers.get('set-cookie')).toBeNull()
    expect(await attempts(teacher.id)).toBe(0)
    expect((await redeem(teacher.email, teacher.code)).status).toBe(200)
  }, 90_000)

  it('signs in normally with a real password that looks like a code', async () => {
    const password = 'abcd-efgh'
    const user = await createUserVerified(fx.payload, {
      email: address('code-shaped-password'),
      name: `${MARK}Code-shaped`,
      password,
    })
    const response = await signIn(user.email, password.toUpperCase().replace('-', ''))
    expect(response.status).toBe(401)
    const ok = await signIn(user.email, password)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('set-cookie')).toContain('payload-token=')
    expect((await ok.json()).user).toMatchObject({ id: user.id })
  }, 30_000)
})
