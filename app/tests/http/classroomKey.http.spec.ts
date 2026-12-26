/**
 * Classroom Navigator's school key over the real network (issue 1090; contract
 * docs/CLASSROOM-MANAGER-API.md §7): who may make and revoke it, from where, and the few reads it
 * opens. What happens to a request already running is in `tests/int/classroomKey.int.spec.ts`.
 *
 * ⚑ "FROM THE SCHOOL SERVER ITSELF" is the port Docker publishes on the server's loopback address alone
 * (`lib/serverOnlyPort.ts`). The test runner reaches it over the Compose network, which
 * `docker-compose.test.yml` trusts as a proxy, so it names the caller with `X-Forwarded-For: 127.0.0.1`
 * and a loopback `Host`. The same request on the main port is a device that forges both. What the
 * published ports really let through, from the server and from its network address, is checked in
 * `scripts/test-restore-db-stack.sh`. `fetch` cannot set `Host`, so this uses `node:http`.
 */
import { randomUUID } from 'node:crypto'
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'

import { sql } from '@payloadcms/db-postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { clearLoginTargetBudget, drizzleOf } from '../helpers/db'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { HTTP_BASE, login } from '../helpers/httpWire'

const MAKE = '/api/v1/classroom/key'
const REVOKE = '/api/manage/classroom-key/revoke'
const STAFF = '/api/v1/classroom/staff'

type Headers = Record<string, string>
type Answer = { status: number; headers: IncomingHttpHeaders; text: string }

const SERVER: Headers = { Host: '127.0.0.1:13001', 'X-Forwarded-For': '127.0.0.1' }
const SERVER_ONLY = new URL(HTTP_BASE)
SERVER_ONLY.port = '13001'
const MAIN = new URL(HTTP_BASE)
const cookie = (token: string): Headers => ({ Cookie: `payload-token=${token}` })
const withKey = (key: string): Headers => ({ Authorization: `classroom-keys API-Key ${key}` })

/** One request, from the server itself unless `headers` or `base` says otherwise. */
function send(
  method: string,
  path: string,
  headers: Headers = {},
  body?: unknown,
  base = SERVER_ONLY,
): Promise<Answer> {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: base.hostname,
        port: base.port || 80,
        path,
        method,
        headers: {
          ...SERVER,
          ...(payload === undefined
            ? {}
            : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
          ...headers,
        },
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => (text += chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }))
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    req.end(payload)
  })
}

const ROLES = ['siteAdmin', 'subjectAdmin', 'teacher'] as const
let fx: RoleFixture
const tokens = {} as Record<(typeof ROLES)[number], string>

const removeKeys = () => drizzleOf(fx.payload).execute(sql`DELETE FROM classroom_keys`)

async function makeKey(): Promise<string> {
  const res = await send('POST', MAKE, cookie(tokens.siteAdmin))
  expect(res.status, res.text).toBe(201)
  return (JSON.parse(res.text) as { key: string }).key
}

function expectRefused(res: Answer, status: number, error: string, label = '') {
  expect(res.status, `${label} ${res.text}`).toBe(status)
  expect(JSON.parse(res.text)).toEqual({ error })
  expect(res.headers['cache-control']).toContain('no-store')
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of ROLES) tokens[role] = await login(fx.users[role].email, fx.password)
})

beforeEach(() => removeKeys())

afterAll(async () => {
  if (!fx) return
  await removeKeys()
  for (const role of ROLES) await clearLoginTargetBudget(fx.payload, fx.users[role].email)
  await fx.teardown()
})

describe('making the key', () => {
  it('is for a signed-in Site Administrator only', async () => {
    expectRefused(await send('POST', MAKE), 401, 'not_signed_in')
    for (const role of ['teacher', 'subjectAdmin'] as const) {
      expectRefused(await send('POST', MAKE, cookie(tokens[role])), 403, 'forbidden', role)
    }
  })

  it.each<[string, Headers]>([
    ['a device on the school network', { 'X-Forwarded-For': '192.168.1.20' }],
    ['a device that adds a loopback address', { 'X-Forwarded-For': '127.0.0.1, 192.168.1.20' }],
    ['the server’s network name', { Host: 'ares.local:3001' }],
    ['a proxy', { Forwarded: 'for=127.0.0.1' }],
    ['another website', { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }],
  ])('is refused from %s', async (_label, headers) => {
    const key = await makeKey()
    const res = await send('POST', MAKE, { ...cookie(tokens.siteAdmin), ...headers })
    expectRefused(res, 403, 'not_from_server')
    // The refusal changed nothing.
    expect((await send('GET', STAFF, withKey(key))).status).toBe(200)
  })

  it('is refused on the main port, however the caller dresses it up', async () => {
    const key = await makeKey()
    const guesses: Headers[] = [{}, { 'X-Lesson3-Server-Only': 'a guess' }]
    for (const extra of guesses) {
      const headers = { ...cookie(tokens.siteAdmin), ...extra }
      const res = await send('POST', MAKE, headers, undefined, MAIN)
      expectRefused(res, 403, 'not_from_server')
    }
    expect((await send('GET', STAFF, withKey(key))).status).toBe(200)
  })

  it('answers 201 with the secret once, and never shows it again', async () => {
    const res = await send('POST', MAKE, cookie(tokens.siteAdmin))
    expect(res.status, res.text).toBe(201)
    expect(res.headers['cache-control']).toContain('no-store')
    const made = JSON.parse(res.text) as { key: string; createdAt: string }
    expect(Object.keys(made).sort()).toEqual(['createdAt', 'key'])
    expect(made.key).toMatch(/^[\w-]{43}$/)
    expect(Math.abs(Date.now() - Date.parse(made.createdAt))).toBeLessThan(5 * 60_000)

    for (const path of [MAKE, '/api/classroom-keys', '/api/classroom-keys/me', '/manage']) {
      const later = await send('GET', path, cookie(tokens.siteAdmin))
      expect(later.text, path).not.toContain(made.key)
    }
    const native = await send('GET', '/api/classroom-keys', cookie(tokens.siteAdmin))
    expect(native.status).toBeGreaterThanOrEqual(400)
  })

  it('replaces the key: the old one stops at once', async () => {
    const first = await makeKey()
    const second = await makeKey()
    expectRefused(await send('GET', STAFF, withKey(first)), 401, 'not_signed_in')
    expect((await send('GET', STAFF, withKey(second))).status).toBe(200)
  })
})

describe('using the key', () => {
  let key: string
  beforeEach(async () => {
    key = await makeKey()
  })

  it('reads the staff list and one staff member, exactly as a Site Administrator does', async () => {
    for (const path of [STAFF, `${STAFF}/${fx.users.teacher.uid}`]) {
      const byKey = await send('GET', path, withKey(key))
      const byPerson = await send('GET', path, cookie(tokens.siteAdmin))
      expect(byKey.status, byKey.text).toBe(200)
      expect(JSON.parse(byKey.text)).toEqual(JSON.parse(byPerson.text))
      expect(byKey.headers['cache-control']).toContain('no-store')
    }
  })

  it('opens the Official content routes only on the server port', async () => {
    const root = '/api/v1/classroom'
    const current = await send('GET', `${root}/current`, withKey(key))
    expect(current.status, current.text).toBe(200)
    expect(JSON.parse(current.text)).toHaveProperty('units')
    expectRefused(
      await send('GET', `${root}/current`, withKey(key), undefined, MAIN),
      403,
      'not_from_server',
    )
    for (const path of [
      `${root}/units/unknown/documents/lessonSequence?format=docx`,
      `${root}/lessons/unknown/presentation?format=pptx`,
      `${root}/lessons/unknown/aids`,
    ]) {
      expectRefused(await send('GET', path, withKey(key)), 404, 'not_found')
      expectRefused(await send('GET', path, withKey(key), undefined, MAIN), 403, 'not_from_server')
      expectRefused(
        await send('GET', path, { ...withKey('wrong'), ...cookie(tokens.teacher) }),
        401,
        'not_signed_in',
      )
    }
  })

  it('never opens a teacher’s own notes, even beside that teacher’s cookie', async () => {
    const path = '/api/v1/classroom/lessons/unknown/my-notes'
    for (const beside of [{}, cookie(tokens.teacher)]) {
      const good = { ...withKey(key), ...beside }
      expectRefused(await send('GET', path, good), 403, 'teacher_only')
      expectRefused(await send('GET', path, good, undefined, MAIN), 403, 'not_from_server')
      const bad = { ...withKey('wrong'), ...beside }
      expectRefused(await send('GET', path, bad), 401, 'not_signed_in')
    }
  })

  it('saves no note for later, even beside a teacher’s cookie', async () => {
    const path = '/api/v1/classroom/lessons/unknown/feedback-notes'
    const note = {
      noteId: randomUUID(),
      about: 'lesson',
      text: 'Sent with the school key',
      writtenAt: new Date().toISOString(),
    }
    for (const beside of [{}, cookie(tokens.teacher)]) {
      const good = { ...withKey(key), ...beside }
      expectRefused(await send('POST', path, good, note), 403, 'teacher_only')
      expectRefused(await send('POST', path, good, note, MAIN), 403, 'not_from_server')
      const bad = { ...withKey('wrong'), ...beside }
      expectRefused(await send('POST', path, bad, note), 401, 'not_signed_in')
    }
    const saved = await fx.payload.count({
      collection: 'feedback-notes',
      where: { clientNoteId: { equals: note.noteId } },
    })
    expect(saved.totalDocs).toBe(0)
  })

  it('works from the server itself only, and says nothing about the key to anyone else', async () => {
    const elsewhere: Headers[] = [
      { 'X-Forwarded-For': '192.168.1.20' },
      { Host: 'ares.local:3001' },
    ]
    for (const secret of [key, 'wrong']) {
      for (const headers of elsewhere) {
        const res = await send('GET', STAFF, { ...withKey(secret), ...headers })
        expectRefused(res, 403, 'not_from_server')
      }
      // The main port, with every header a caller from the server itself has.
      const main = await send('GET', STAFF, withKey(secret), undefined, MAIN)
      expectRefused(main, 403, 'not_from_server')
    }
  })

  it('refuses a wrong key, even beside a Site Administrator’s cookie', async () => {
    const headers = { ...withKey('wrong'), ...cookie(tokens.siteAdmin) }
    expectRefused(await send('GET', STAFF, headers), 401, 'not_signed_in')
  })

  // With and without a good cookie: a key must never be answered as the person beside it.
  it.each([
    ['GET', '/api/v1/classroom/me'],
    ['GET', '/api/users'],
    ['GET', '/api/users/me'],
    ['GET', '/api/lesson-plans'],
    ['GET', '/api/lesson-bundle-versions'],
    ['GET', '/api/deck-versions'],
    ['GET', '/api/edit-recovery'],
    ['GET', '/api/payload-preferences/nav'],
    ['GET', '/api/classroom-keys'],
    ['GET', '/api/classroom-keys/me'],
    ['POST', '/api/classroom-keys/refresh-token'],
    ['POST', '/api/classroom-keys'],
    ['POST', MAKE],
    ['POST', REVOKE],
    ['POST', STAFF],
    ['POST', '/api/users'],
    ['PATCH', '/api/users/1'],
    ['DELETE', '/api/users/1'],
    ['POST', '/api/lesson-plans'],
    ['POST', '/api/lesson-bundle-versions'],
    ['PATCH', '/api/lesson-bundle-versions/1'],
    ['GET', '/manage'],
    ['GET', '/'],
    ['POST', '/manage'],
  ])('is refused on %s %s', async (method, path) => {
    const body = method === 'POST' || method === 'PATCH' ? {} : undefined
    for (const beside of [{}, cookie(tokens.siteAdmin)]) {
      const res = await send(method, path, { ...withKey(key), ...beside }, body)
      expectRefused(res, 401, 'not_signed_in', `${method} ${path}`)
    }
  })
})

describe('revoking the key', () => {
  it('needs a Site Administrator and their password, then the next request gets 401', async () => {
    const key = await makeKey()
    const revoke = (headers: Headers, body: unknown) => send('POST', REVOKE, headers, body)
    const right = { password: fx.password }
    expect((await revoke({}, right)).status).toBe(401)
    expect((await revoke(cookie(tokens.teacher), right)).status).toBe(403)
    expect((await revoke(cookie(tokens.subjectAdmin), right)).status).toBe(403)
    expect((await revoke(cookie(tokens.siteAdmin), {})).status).toBe(400)
    expect((await revoke(cookie(tokens.siteAdmin), { password: 'wrong' })).status).toBe(401)
    expect((await send('GET', STAFF, withKey(key))).status).toBe(200)

    // From Manage in a browser, so on the main port and from any machine.
    const outside = { 'X-Forwarded-For': '192.168.1.20', Host: 'ares.local:3001' }
    const headers = { ...cookie(tokens.siteAdmin), ...outside }
    const done = await send('POST', REVOKE, headers, right, MAIN)
    expect(done.status, done.text).toBe(200)
    expectRefused(await send('GET', STAFF, withKey(key)), 401, 'not_signed_in')
  })
})
