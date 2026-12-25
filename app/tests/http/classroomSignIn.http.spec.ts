/**
 * One sign-in with Classroom Navigator over the real network (issue 1088; the contract is
 * docs/CLASSROOM-MANAGER-API.md §4).
 *
 * - "Who is this?" (§4.3): `GET /api/v1/classroom/me` with only the `payload-token` cookie, as
 *   Classroom Navigator's server sends it (no Origin, no browser headers): 401 for every kind of
 *   "no", 200 with exactly five fields otherwise.
 * - Keep-alive and sign-out (§4.4, §4.5): Payload's own `refresh-token` and `logout`, called the same
 *   way, answer with a `Set-Cookie` that can be passed back to the browser unchanged. This app runs
 *   with `SERVER_URL` empty; the same calls under its strict CSRF check are in
 *   `tests/int/classroomServerCalls.int.spec.ts`.
 * - The hand-off (§4.1, §4.2): `/login?then=classroom` sends a signed-in person to `/cbe/` on the
 *   request's own `Host`, without the port; no forwarding header and no other return address is
 *   ever followed. A first sign-in sees the teaching grid first, then goes on.
 * - The setting (Manage → System) hides the tick box and the account-menu button when it is off.
 *
 * Runs like the rest of `tests/http`: a running app plus a seedable database, at `E2E_BASE_URL`.
 */
import { request as httpRequest } from 'node:http'

import { sql } from '@payloadcms/db-postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { clearLoginTargetBudget, drizzleOf } from '../helpers/db.js'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  setClassroomManager,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures.js'
import { HTTP_BASE, login, url } from '../helpers/httpWire.js'
import type { User } from '../../src/payload-types.js'

const ME = '/api/v1/classroom/me'
const CLASSROOM_BUTTON = '>Classroom Navigator</button>'
const CONTENT_BUTTON = '>Content Manager</button>'
/** Classroom Navigator on the host the tests reach the app by, without its port. */
const CLASSROOM = `http://${new URL(HTTP_BASE).hostname}/cbe/`

let fx: RoleFixture
let originalSetting = true
const extraUsers: User[] = []
const emails: string[] = []

/** Only the cookie: what Classroom Navigator's server passes on from the browser. */
const cookie = (token: string) => ({ Cookie: `payload-token=${token}` })

async function signIn(user: { email: string }, password = fx.password): Promise<string> {
  emails.push(user.email.toLowerCase())
  return login(user.email, password)
}

async function scratchUser(label: string): Promise<User> {
  const user = await createUserVerified(fx.payload, {
    name: `${MARK}${label}`,
    email: `${MARK.toLowerCase()}classroom-${label}-${Date.now()}@example.com`,
    password: fx.password,
  })
  extraUsers.push(user)
  return user
}

const me = (headers: Record<string, string> = {}) => fetch(url(ME), { headers })

async function expectNotSignedIn(res: Response) {
  expect(res.status).toBe(401)
  expect(await res.json()).toEqual({ error: 'not_signed_in' })
}

/** Where a GET sends us: the Location header, or null when it answers with a page. */
async function landing(path: string, headers: Record<string, string> = {}) {
  const res = await fetch(url(path), { headers, redirect: 'manual' })
  if (res.status < 300 || res.status >= 400) return null
  return new URL(res.headers.get('location')!, url('/')).href
}

/**
 * Where a GET sent with this exact `Host` header goes: the raw Location, or null for a page. `fetch`
 * always sends the URL's own host, so this uses `node:http`, as a browser on another address would.
 */
function landingFor(
  host: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<string | null> {
  const base = new URL(HTTP_BASE)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: base.hostname,
        port: base.port || 80,
        path,
        method: 'GET',
        headers: { ...headers, Host: host },
      },
      (res) => {
        res.resume()
        const status = res.statusCode ?? 0
        resolve(status >= 300 && status < 400 ? (res.headers.location ?? null) : null)
      },
    )
    req.on('error', reject)
    req.end()
  })
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  originalSetting = await setClassroomManager(fx.payload, true)
})

afterAll(async () => {
  if (!fx) return
  await setClassroomManager(fx.payload, originalSetting)
  for (const email of new Set(emails)) await clearLoginTargetBudget(fx.payload, email)
  for (const user of extraUsers) await deleteUserFixture(fx.payload, user.id).catch(() => {})
  await fx.teardown()
})

describe('GET /api/v1/classroom/me — "who is this?"', () => {
  it('answers 401 not_signed_in with no cookie, or a cookie that is not a sign-in', async () => {
    await expectNotSignedIn(await me())
    await expectNotSignedIn(await me(cookie('not-a-token')))
    await expectNotSignedIn(await me(cookie('')))
  })

  it('answers exactly the five contract fields for a signed-in Teacher', async () => {
    const before = Date.now()
    const res = await me(cookie(await signIn(fx.users.teacher)))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    const body = (await res.json()) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(
      ['email', 'id', 'name', 'sessionExpiresAt', 'siteAdministrator'].sort(),
    )
    const stored = await fx.payload.findByID({
      collection: 'users',
      id: fx.users.teacher.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(body).toMatchObject({
      id: stored.uid,
      name: stored.name,
      email: stored.email,
      siteAdministrator: false,
    })
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/)
    // The 2-hour sign-in window (Users `tokenExpiration`), counted from this sign-in.
    const expires = Date.parse(String(body.sessionExpiresAt))
    expect(expires).toBeGreaterThan(before + 7_100_000)
    expect(expires).toBeLessThanOrEqual(Date.now() + 7_200_000 + 1_000)
  })

  it('says siteAdministrator only for a Site Administrator (a Subject Administrator is a teacher)', async () => {
    const admin = await (await me(cookie(await signIn(fx.users.siteAdmin)))).json()
    expect(admin.siteAdministrator).toBe(true)
    const subjectAdmin = await (await me(cookie(await signIn(fx.users.subjectAdmin)))).json()
    expect(subjectAdmin.siteAdministrator).toBe(false)
  })

  it('answers 401 for a disabled account, even while its sign-in is still stored', async () => {
    const user = await scratchUser('disabled')
    const token = await signIn(user)
    expect((await me(cookie(token))).status).toBe(200)
    // On the trusted path, without the disable endpoint's session wipe: the endpoint's own check.
    await fx.payload.update({
      collection: 'users',
      id: user.id,
      data: { signInDisabled: true } as never,
      overrideAccess: true,
    })
    await expectNotSignedIn(await me(cookie(token)))
  })

  it('answers 401, not a redirect, for an account that must still choose a password', async () => {
    const user = await scratchUser('must-choose')
    const token = await signIn(user)
    await drizzleOf(fx.payload).execute(
      sql`UPDATE users SET must_change_password = true WHERE id = ${user.id}`,
    )
    const res = await fetch(url(ME), { headers: cookie(token), redirect: 'manual' })
    await expectNotSignedIn(res)
  })
})

describe('keep-alive and sign-out with only the cookie (§4.4, §4.5)', () => {
  it('refresh-token answers with a renewed payload-token cookie that keeps the sign-in', async () => {
    const token = await signIn(fx.users.editor)
    const first = await (await me(cookie(token))).json()
    const res = await fetch(url('/api/users/refresh-token'), {
      method: 'POST',
      headers: cookie(token),
    })
    expect(res.status).toBe(200)
    const setCookie = res.headers.get('set-cookie') ?? ''
    expect(setCookie).toMatch(/^payload-token=[^;]+;/)
    expect(setCookie).toMatch(/HttpOnly/i)
    expect(setCookie).toMatch(/Path=\//)
    const renewed = setCookie.match(/^payload-token=([^;]+);/)![1]
    const after = await me(cookie(renewed))
    expect(after.status).toBe(200)
    const body = await after.json()
    expect(body.id).toBe(first.id)
    expect(Date.parse(body.sessionExpiresAt)).toBeGreaterThanOrEqual(
      Date.parse(first.sessionExpiresAt),
    )
  })

  it('logout answers with a cookie that clears the sign-in, and "who is this?" then says 401', async () => {
    const token = await signIn(fx.users.editor)
    expect((await me(cookie(token))).status).toBe(200)
    const res = await fetch(url('/api/users/logout'), { method: 'POST', headers: cookie(token) })
    expect(res.status).toBe(200)
    const setCookie = res.headers.get('set-cookie') ?? ''
    expect(setCookie).toMatch(/^payload-token=;/)
    const expires = setCookie.match(/Expires=([^;]+)/i)?.[1]
    expect(Date.parse(expires!)).toBeLessThan(Date.now())
    await expectNotSignedIn(await me(cookie(token)))
  })
})

describe('/login?then=classroom — the hand-off (§4.1, §4.2)', () => {
  it('sends a signed-in person to /cbe/ on the host they used, without the port', async () => {
    const headers = cookie(await signIn(fx.users.teacher))
    expect(await landing('/login?then=classroom', headers)).toBe(CLASSROOM)
    expect(await landingFor('ares.local:3001', '/login?then=classroom', headers)).toBe(
      'http://ares.local/cbe/',
    )
    expect(await landingFor('10.42.0.1:3001', '/login?then=classroom', headers)).toBe(
      'http://10.42.0.1/cbe/',
    )
    expect(await landingFor('localhost', '/login?then=classroom', headers)).toBe(
      'http://localhost/cbe/',
    )
  })

  // ⚑ On a direct request nothing proves a proxy sent these, and Next.js keeps what the caller sent.
  it("ignores forwarding headers: only the request's own Host and the server's setting count", async () => {
    const headers = cookie(await signIn(fx.users.teacher))
    const forgeries: Record<string, string>[] = [
      { 'X-Forwarded-Host': 'evil.example' },
      { 'X-Forwarded-Host': 'evil.example:3001', 'X-Forwarded-Proto': 'https' },
      { 'X-Forwarded-Proto': 'https' },
      { 'X-Forwarded-Host': 'ares.local.evil.example' },
      { Forwarded: 'host=evil.example;proto=https' },
      { 'X-Forwarded-Server': 'evil.example', 'X-Original-Host': 'evil.example' },
      { 'X-Host': 'evil.example', 'X-Forwarded-Port': '443' },
    ]
    for (const forged of forgeries) {
      const where = JSON.stringify(forged)
      expect(
        await landingFor('ares.local:3001', '/login?then=classroom', { ...headers, ...forged }),
        where,
      ).toBe('http://ares.local/cbe/')
      expect(await landing('/login?then=classroom', { ...headers, ...forged }), where).toBe(
        CLASSROOM,
      )
    }
  })

  it('follows no other return address: absolute, //host, another host or another path', async () => {
    const headers = cookie(await signIn(fx.users.teacher))
    const home = url('/')
    for (const query of [
      'then=classroom&next=https%3A%2F%2Fevil.example%2F',
      'then=classroom&next=%2F%2Fevil.example',
      'then=classroom&redirect=https%3A%2F%2Fevil.example%2F',
      'then=classroom&host=evil.example',
      'then=classroom&cbe=%2F%2Fevil.example',
    ]) {
      expect(await landing(`/login?${query}`, headers), query).toBe(CLASSROOM)
    }
    for (const query of [
      'then=https%3A%2F%2Fevil.example%2Fcbe%2F',
      'then=%2F%2Fevil.example',
      'then=evil.example',
      'then=%2Fcbe%2F',
      'then=%2Fadmin',
      'then=Classroom',
      'then=classroom&then=%2F%2Fevil.example',
      'next=%2F%2Fevil.example',
      'next=https%3A%2F%2Fevil.example%2F',
      'next=%2F%5Cevil.example',
    ]) {
      expect(await landing(`/login?${query}`, headers), query).toBe(home)
    }
    // A Host that carries a path or a user name is not a host: never Classroom Navigator or that
    // site.
    for (const host of ['evil.example/x', 'a@evil.example', 'ares.local\\evil.example']) {
      const location = await landingFor(host, '/login?then=classroom', headers)
      expect(location ?? '', host).not.toMatch(/evil|cbe/)
    }
  })

  it('never redirects a signed-out visitor, whatever the link says', async () => {
    for (const query of ['then=classroom', 'then=%2F%2Fevil.example', 'next=%2F%2Fevil.example']) {
      expect(await landing(`/login?${query}`), query).toBeNull()
    }
  })

  it('the sign-in answer itself never carries an address, whatever the body says', async () => {
    const res = await fetch(url('/api/users/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: fx.users.teacher.email,
        password: fx.password,
        then: 'classroom',
        next: 'https://evil.example/',
        redirect: '//evil.example',
      }),
      redirect: 'manual',
    })
    emails.push(fx.users.teacher.email.toLowerCase())
    expect(res.status).toBe(200)
    expect(res.headers.get('location')).toBeNull()
    expect(JSON.stringify(await res.json())).not.toContain('evil.example')
  })

  it('sends an account that must choose a password to that page, not to Classroom Navigator', async () => {
    const user = await scratchUser('must-choose-hop')
    const token = await signIn(user)
    await drizzleOf(fx.payload).execute(
      sql`UPDATE users SET must_change_password = true WHERE id = ${user.id}`,
    )
    expect(await landing('/login?then=classroom', cookie(token))).toBe(url('/choose-password'))
    // The app choice is available when confirming the first password.
    const html = await (await fetch(url('/choose-password'), { headers: cookie(token) })).text()
    expect(html).toContain('Confirm and go to:')
    expect(html).toContain(CLASSROOM_BUTTON)
    expect(html).toContain(CONTENT_BUTTON)
    await setClassroomManager(fx.payload, false)
    try {
      const off = await (await fetch(url('/choose-password'), { headers: cookie(token) })).text()
      expect(off).not.toContain(CLASSROOM_BUTTON)
      expect(off).toContain('>Save password</button>')
    } finally {
      await setClassroomManager(fx.payload, true)
    }
  })
})

describe('the first-sign-in teaching grid comes first (SPEC §8)', () => {
  const GRID_THEN_CLASSROOM = `/what-i-teach?first=1&next=${encodeURIComponent('/login?then=classroom')}`

  it('sends a first sign-in to the grid, and from there on to Classroom Navigator', async () => {
    const user = await scratchUser('grid-due')
    await drizzleOf(fx.payload).execute(
      sql`UPDATE users SET teaching_grid_completed = false WHERE id = ${user.id}`,
    )
    const token = await signIn(user)
    expect(await landing('/login?then=classroom', cookie(token))).toBe(url(GRID_THEN_CLASSROOM))
    // The grid itself carries the hop on to its Save and Skip buttons.
    const grid = await fetch(url(GRID_THEN_CLASSROOM), {
      headers: cookie(token),
      redirect: 'manual',
    })
    expect(grid.status).toBe(200)
    expect(await grid.text()).toMatch(/next\\?"\s*:\s*\\?"\/login\?then=classroom\\?"/)
    // Skip for now: the grid is done, so the sign-in page now sends the person on.
    const skip = await fetch(url(`/api/users/${user.id}/teaches`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `JWT ${token}` },
      body: JSON.stringify({ skip: true }),
    })
    expect(skip.status).toBe(200)
    expect(await landing('/login?then=classroom', cookie(token))).toBe(CLASSROOM)
    expect(await landing(GRID_THEN_CLASSROOM, cookie(token))).toBe(url('/login?then=classroom'))
  })

  it('the grid accepts the hop and no other sign-in page address', async () => {
    const headers = cookie(await signIn(fx.users.teacher))
    for (const next of [
      '/login?then=classroom&next=%2F%2Fevil.example',
      '/login?then=%2F%2Fevil.example',
      '/login',
      '//evil.example',
      'https://evil.example/',
      '/\\evil.example',
    ]) {
      expect(
        await landing(`/what-i-teach?first=1&next=${encodeURIComponent(next)}`, headers),
        next,
      ).toBe(url('/'))
    }
  })
})

describe('the setting: Classroom Navigator is installed on this server', () => {
  const page = async (path: string, headers: Record<string, string> = {}) =>
    (await fetch(url(path), { headers })).text()
  /** The account menu's state, as the server hands it to the menu (the menu opens in the browser). */
  const menuState = (html: string) =>
    html.match(/classroomManager\\*"\s*:\s*\\*"(ready|notReady)/)?.[1] ?? null

  it('is on by default for this database', async () => {
    const settings = await fx.payload.findGlobal({
      slug: 'system-settings',
      depth: 0,
      overrideAccess: true,
    })
    // Set in beforeAll; what the migration stored is the value beforeAll replaced.
    expect(settings.features?.classroomManager).toBe(true)
    expect(originalSetting).toBe(true)
  })

  it('on: the sign-in page shows the two app buttons and the menu shows the link', async () => {
    await setClassroomManager(fx.payload, true)
    for (const path of ['/login', '/login?then=classroom']) {
      const html = await page(path)
      expect(html).toContain('Sign in and go to:')
      expect(html).toContain(CLASSROOM_BUTTON)
      expect(html).toContain(CONTENT_BUTTON)
      expect(html.indexOf(CLASSROOM_BUTTON)).toBeLessThan(html.indexOf(CONTENT_BUTTON))
    }
    expect(menuState(await page('/', cookie(await signIn(fx.users.teacher))))).toBe('ready')
  })

  it('off: one Sign in button, no menu link, and then=classroom lands on Content Manager', async () => {
    await setClassroomManager(fx.payload, false)
    try {
      for (const path of ['/login', '/login?then=classroom']) {
        const html = await page(path)
        expect(html).not.toContain(CLASSROOM_BUTTON)
        expect(html).not.toContain(CONTENT_BUTTON)
        expect(html).toContain('>Sign in</button>')
      }
      const headers = cookie(await signIn(fx.users.teacher))
      expect(menuState(await page('/', headers))).toBeNull()
      expect(await landing('/login?then=classroom', headers)).toBe(url('/'))
    } finally {
      await setClassroomManager(fx.payload, true)
    }
  })
})
