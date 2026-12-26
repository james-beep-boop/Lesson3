/**
 * Classroom Navigator's cookie-only calls on an HTTPS school (docs/CLASSROOM-MANAGER-API.md
 * §4.3–§4.5 and §8), sent with only the `payload-token` cookie and no browser headers.
 *
 * ⚑ WHY THIS FILE EXISTS. `SERVER_URL` puts the server's address on Payload's CSRF list, and then
 * Payload keeps a cookie only when the request carries an allowed `Origin` or a `Sec-Fetch-Site`
 * header (installed payload `auth/extractJWT.js`). The HTTP suite runs the app with `SERVER_URL`
 * empty, so it never sees that check. Here the same list entry is added to this process's Payload,
 * and each call goes through Payload's REST router after `classroomServerCall`, the rewrite the REST
 * gate (`app/(payload)/api/[...slug]/route.ts`) applies; `tests/unit/copiedServerProxy.spec.ts`
 * pins that the gate applies it.
 */
import { randomUUID } from 'node:crypto'

import { sql } from '@payloadcms/db-postgres'
import { handleEndpoints } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { classroomServerCall } from '../../src/lib/classroomManager'
import { ADVISORY_LOCKS } from '../../src/lib/txDb'
import config from '../../src/payload.config.js'
import { clearLoginTargetBudget, drizzleOf } from '../helpers/db'
import { setForumEnabled, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { stillPendingAfterWindow, whileLockHeld } from '../helpers/rowLocks'

/** What `SERVER_URL=https://school.example.org` adds to Payload's CSRF list. */
const SCHOOL = 'https://school.example.org'
const ME = '/api/v1/classroom/me'
const STAFF = '/api/v1/classroom/staff'

let fx: RoleFixture
let savedCsrf: string[] = []

beforeAll(async () => {
  fx = await setupRoleFixture()
  savedCsrf = [...fx.payload.config.csrf]
  fx.payload.config.csrf.push(SCHOOL)
}, 60_000)

afterAll(async () => {
  if (!fx) return
  fx.payload.config.csrf.splice(0, fx.payload.config.csrf.length, ...savedCsrf)
  await clearLoginTargetBudget(fx.payload, fx.users.teacher.email)
  await clearLoginTargetBudget(fx.payload, fx.users.siteAdmin.email)
  await fx.teardown()
})

async function signIn(user = fx.users.teacher): Promise<string> {
  const { token } = await fx.payload.login({
    collection: 'users',
    data: { email: user.email, password: fx.password },
  })
  if (!token) throw new Error('sign-in returned no token')
  return token
}

/** A call through Payload's REST router, after the REST gate's rewrite unless `gate` is false. */
function send(
  method: 'GET' | 'POST',
  path: string,
  headers: Record<string, string>,
  gate = true,
  body?: unknown,
): Promise<Response> {
  const request = new Request(`http://localhost:3001${path}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (gate) classroomServerCall(request, path)
  return handleEndpoints({ config, request })
}

const cookie = (token: string) => ({ Cookie: `payload-token=${token}` })

describe('with SERVER_URL set (strict CSRF)', () => {
  it('Payload alone drops the cookie of a call with no browser headers (what the gate fixes)', async () => {
    const token = await signIn()
    const res = await send('GET', ME, cookie(token), false)
    expect(res.status).toBe(401)
  })

  it('"who is this?" answers 200 for the cookie alone', async () => {
    const res = await send('GET', ME, cookie(await signIn()))
    expect(res.status, await res.clone().text()).toBe(200)
    const stored = await fx.payload.findByID({
      collection: 'users',
      id: fx.users.teacher.id,
      depth: 0,
      overrideAccess: true,
    })
    expect((await res.json()).id).toBe(stored.uid)
  })

  it('accepts only a Site Administrator on the two staff reads with the cookie alone', async () => {
    const admin = cookie(await signIn(fx.users.siteAdmin))
    const teacher = cookie(await signIn())
    for (const path of [STAFF, `${STAFF}/${fx.users.teacher.uid}`]) {
      expect((await send('GET', path, admin)).status).toBe(200)
      expect((await send('GET', path, teacher)).status).toBe(403)
      expect((await send('GET', path, { ...admin, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(
        401,
      )
    }
  })

  describe('a note for later (contract §6a)', () => {
    const NOTES = '/api/v1/classroom/lessons/no-such-lesson/feedback-notes'
    const note = () => ({
      noteId: randomUUID(),
      about: 'lesson',
      text: 'Too long',
      writtenAt: new Date().toISOString(),
    })
    beforeAll(() => setForumEnabled(fx.payload, true))

    it('is accepted with the cookie alone, and refused from another website', async () => {
      const teacher = cookie(await signIn())
      // Signed in, so the answer is about the lesson. Payload alone drops the cookie.
      const accepted = await send('POST', NOTES, teacher, true, note())
      expect(accepted.status, await accepted.clone().text()).toBe(404)
      expect(await accepted.json()).toEqual({ error: 'not_found' })
      expect((await send('POST', NOTES, teacher, false, note())).status).toBe(401)
      const other = { ...teacher, Origin: 'https://evil.example' }
      expect((await send('POST', NOTES, other, true, note())).status).toBe(401)
    })

    it('is refused when the account is turned off while the note waits its turn', async () => {
      const teacher = cookie(await signIn())
      const { id } = fx.users.teacher
      let waiting!: Promise<Response>
      try {
        await whileLockHeld(
          fx.payload,
          sql`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.feedbackNotes.classifier}, ${id})`,
          async (tx) => {
            waiting = send('POST', NOTES, teacher, true, note())
            expect(await stillPendingAfterWindow(waiting)).toBe(true)
            await tx.execute(sql`UPDATE users SET sign_in_disabled = true WHERE id = ${id}`)
          },
        )
        const res = await waiting
        expect(res.status).toBe(401)
        expect(await res.json()).toEqual({ error: 'not_signed_in' })
      } finally {
        await drizzleOf(fx.payload).execute(
          sql`UPDATE users SET sign_in_disabled = false WHERE id = ${id}`,
        )
      }
    })
  })

  it('refresh-token answers with a renewed cookie that keeps the sign-in', async () => {
    const res = await send('POST', '/api/users/refresh-token', cookie(await signIn()))
    expect(res.status, await res.clone().text()).toBe(200)
    const renewed = (res.headers.get('set-cookie') ?? '').match(/^payload-token=([^;]+);/)?.[1]
    expect(renewed).toBeTruthy()
    expect((await send('GET', ME, cookie(renewed!))).status).toBe(200)
  })

  it('logout answers with a cookie that clears the sign-in, which then answers 401', async () => {
    const token = await signIn()
    const res = await send('POST', '/api/users/logout', cookie(token))
    expect(res.status, await res.clone().text()).toBe(200)
    expect(res.headers.get('set-cookie') ?? '').toMatch(/^payload-token=;/)
    expect((await send('GET', ME, cookie(token))).status).toBe(401)
  })

  // A browser's request from another site keeps Payload's check: the gate leaves it as it came.
  it.each<Record<string, string>>([
    { Origin: 'https://evil.example' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { Origin: 'http://school.example.org' },
  ])('still refuses the cookie of a browser request carrying %o', async (browser) => {
    const token = await signIn()
    expect((await send('GET', ME, { ...cookie(token), ...browser })).status).toBe(401)
    const refresh = await send('POST', '/api/users/refresh-token', { ...cookie(token), ...browser })
    expect(refresh.status).not.toBe(200)
    expect(refresh.headers.get('set-cookie')).toBeNull()
    // The sign-in is still there: the refused logout ended nothing.
    await send('POST', '/api/users/logout', { ...cookie(token), ...browser })
    expect((await send('GET', ME, cookie(token))).status).toBe(200)
  })

  it('accepts a browser request from the school address itself, as before', async () => {
    const res = await send('GET', ME, { ...cookie(await signIn()), Origin: SCHOOL })
    expect(res.status).toBe(200)
  })
})
