/**
 * Classroom Navigator's school key against a real database (issue 1090; contract
 * docs/CLASSROOM-MANAGER-API.md §7): there is only ever one key, a replaced or revoked key stops at
 * once even for a request already running, or when an older database brings it back, and a change that
 * fails leaves the old key working. The same calls over the network, and everything the key may not
 * reach, are in `tests/http/classroomKey.http.spec.ts`; a real restore of a real backup is in
 * `scripts/test-restore-db-stack.sh`.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { sql } from '@payloadcms/db-postgres'
import { handleEndpoints } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { classroomServerCall } from '../../src/lib/classroomManager'
import { ADVISORY_LOCKS } from '../../src/lib/txDb'
import config from '../../src/payload.config.js'
import { clearLoginTargetBudget, drizzleOf, rowsOf } from '../helpers/db'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { stillPendingAfterWindow, whileLockHeld } from '../helpers/rowLocks'

const MAKE = '/api/v1/classroom/key'
const REVOKE = '/api/manage/classroom-key/revoke'
const STAFF = '/api/v1/classroom/staff'

/** The login-client tracker (`scripts/login-client.mjs`), which the app's server loads at start. */
const TRACKER = Symbol.for('lesson3.loginClients')
const globals = globalThis as unknown as Record<symbol, unknown>
const savedTracker = globals[TRACKER]
const REQUEST_TOKEN = randomUUID()
/** What the port only the server can reach adds (`lib/serverOnlyPort.ts`). */
const PASS_KEY = Symbol.for('lesson3.serverOnlyPass')
const PASS = randomUUID()
let cacheDir: string

let fx: RoleFixture
let admin: string

beforeAll(async () => {
  globals[TRACKER] = { clients: new Map([[REQUEST_TOKEN, '127.0.0.1']]) }
  globals[PASS_KEY] = PASS
  cacheDir = await mkdtemp(join(tmpdir(), 'lesson3-classroom-key-int-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', cacheDir)
  fx = await setupRoleFixture()
  admin = await signIn(fx.users.siteAdmin.email)
}, 60_000)

beforeEach(() => removeKeys())

afterAll(async () => {
  globals[TRACKER] = savedTracker
  delete globals[PASS_KEY]
  vi.unstubAllEnvs()
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true })
  if (!fx) return
  await removeKeys()
  await clearLoginTargetBudget(fx.payload, fx.users.siteAdmin.email)
  await fx.teardown()
})

const removeKeys = () => drizzleOf(fx.payload).execute(sql`DELETE FROM classroom_keys`)

const storedKeys = async () =>
  rowsOf<{ id: number; api_key: string; api_key_index: string }>(
    await drizzleOf(fx.payload).execute(
      sql`SELECT id, api_key, api_key_index FROM classroom_keys ORDER BY id`,
    ),
  )

async function signIn(email: string): Promise<string> {
  const { token } = await fx.payload.login({
    collection: 'users',
    data: { email, password: fx.password },
  })
  if (!token) throw new Error('sign-in returned no token')
  return token
}

/** A call from the school server itself, through Payload's REST router. */
function send(
  method: 'GET' | 'POST',
  path: string,
  headers: Record<string, string>,
  { body, gate = true }: { body?: unknown; gate?: boolean } = {},
): Promise<Response> {
  const request = new Request(`http://127.0.0.1:13001${path}`, {
    method,
    headers: {
      host: '127.0.0.1:13001',
      'x-lesson3-login-request': REQUEST_TOKEN,
      'x-lesson3-server-only': PASS,
      'content-type': 'application/json',
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (gate) classroomServerCall(request, path)
  return handleEndpoints({ config, request })
}

const cookie = (token: string) => ({ cookie: `payload-token=${token}` })
const make = (token = admin) => send('POST', MAKE, cookie(token))
const readStaff = (key: string) =>
  send('GET', STAFF, { authorization: `classroom-keys API-Key ${key}` })

async function makeKey(): Promise<string> {
  const res = await make()
  expect(res.status, await res.clone().text()).toBe(201)
  return ((await res.json()) as { key: string }).key
}

describe('one key at a time', () => {
  it('stores the secret encrypted, and a replacement is a new row that ends the old key', async () => {
    const first = await makeKey()
    const [before, ...others] = await storedKeys()
    expect(others).toEqual([])
    expect(before!.api_key).toBeTruthy()
    expect(JSON.stringify(before)).not.toContain(first)
    expect((await readStaff(first)).status).toBe(200)

    const second = await makeKey()
    const after = await storedKeys()
    expect(after).toHaveLength(1)
    // `classroomRead` recognises a replaced key by its row, so the row must not be reused.
    expect(after[0]!.id).not.toBe(before!.id)
    expect((await readStaff(first)).status).toBe(401)
    expect((await readStaff(second)).status).toBe(200)
  })

  it('leaves one working key when several are made together', async () => {
    const keys = await Promise.all([makeKey(), makeKey(), makeKey()])
    expect(await storedKeys()).toHaveLength(1)
    const answers = []
    for (const key of keys) answers.push((await readStaff(key)).status)
    expect(answers.sort()).toEqual([200, 401, 401])
  })

  it('keeps the old key when making the new one fails', async () => {
    const key = await makeKey()
    const create = vi.spyOn(fx.payload, 'create').mockRejectedValueOnce(new Error('disk full'))
    try {
      expect((await make()).status).toBe(500)
    } finally {
      create.mockRestore()
    }
    expect((await readStaff(key)).status).toBe(200)
  })

  it('changes nothing when the record outside the database cannot be written', async () => {
    const key = await makeKey()
    // A folder where the new record is written first, so the write fails for any user, root included.
    const inTheWay = join(cacheDir, 'classroom-key', 'current.tmp')
    await mkdir(inTheWay)
    try {
      expect((await make()).status).toBe(500)
      const revoke = await send('POST', REVOKE, cookie(admin), { body: { password: fx.password } })
      expect(revoke.status).toBe(500)
    } finally {
      await rm(inTheWay, { recursive: true })
    }
    expect((await readStaff(key)).status).toBe(200)
  })

  it('makes nothing for someone who stopped being a Site Administrator while waiting', async () => {
    const key = await makeKey()
    const leaving = await createUserVerified(fx.payload, {
      name: `${MARK}Leaving admin`,
      email: `${MARK.toLowerCase()}leaving-admin@example.com`,
      password: fx.password,
      roles: ['siteAdmin'],
    })
    try {
      const token = await signIn(leaving.email)
      const { classifier, key: lock } = ADVISORY_LOCKS.classroomKey
      let waiting!: Promise<Response>
      await whileLockHeld(
        fx.payload,
        sql`SELECT pg_advisory_xact_lock(${classifier}, ${lock})`,
        async (tx) => {
          waiting = make(token)
          expect(await stillPendingAfterWindow(waiting)).toBe(true)
          await tx.execute(sql`DELETE FROM users_roles WHERE parent_id = ${leaving.id}`)
        },
      )
      expect((await waiting).status).toBe(403)
    } finally {
      await clearLoginTargetBudget(fx.payload, leaving.email)
      await deleteUserFixture(fx.payload, leaving.id)
    }
    expect((await readStaff(key)).status).toBe(200)
  })
})

describe('a revoked key', () => {
  it('stops at once, and only the right password revokes it', async () => {
    const key = await makeKey()
    const revoke = (body: unknown) => send('POST', REVOKE, cookie(admin), { body })
    expect((await revoke({})).status).toBe(400)
    expect((await revoke({ password: 'not the password' })).status).toBe(401)
    expect((await readStaff(key)).status).toBe(200)

    expect((await revoke({ password: fx.password })).status).toBe(200)
    expect(await storedKeys()).toEqual([])
    expect((await readStaff(key)).status).toBe(401)
    // The confirmation signed nobody out.
    expect((await make()).status).toBe(201)
  })

  it('stays dead when an older database brings its row back', async () => {
    // What a restored backup, an undo and a go-back all do: the rows of then, in place of the rows of now.
    const rowsNow = () =>
      drizzleOf(fx.payload).execute(sql`CREATE TABLE classroom_keys_then AS TABLE classroom_keys`)
    const putBack = async () => {
      await removeKeys()
      const db = drizzleOf(fx.payload)
      await db.execute(sql`INSERT INTO classroom_keys SELECT * FROM classroom_keys_then`)
    }
    const revoked = await makeKey()
    await rowsNow()
    try {
      await putBack()
      // A key that is still the school's key survives a restore: nobody has to connect again.
      expect((await readStaff(revoked)).status).toBe(200)

      const replacement = await makeKey()
      await putBack()
      expect((await readStaff(revoked)).status).toBe(401)
      expect((await readStaff(replacement)).status).toBe(401)

      await makeKey()
      const done = await send('POST', REVOKE, cookie(admin), { body: { password: fx.password } })
      expect(done.status).toBe(200)
      await putBack()
      expect(await storedKeys()).toHaveLength(1)
      expect((await readStaff(revoked)).status).toBe(401)

      const next = await makeKey()
      expect((await readStaff(next)).status).toBe(200)
    } finally {
      await drizzleOf(fx.payload).execute(sql`DROP TABLE classroom_keys_then`)
    }
  })

  it('gets 401 for a request that was already running when it was revoked', async () => {
    const key = await makeKey()
    let waiting!: Promise<Response>
    // The staff read waits for this table, after Payload has accepted the key.
    await whileLockHeld(fx.payload, sql`LOCK TABLE users IN ACCESS EXCLUSIVE MODE`, async (tx) => {
      waiting = readStaff(key)
      expect(await stillPendingAfterWindow(waiting)).toBe(true)
      await tx.execute(sql`DELETE FROM classroom_keys`)
    })
    const res = await waiting
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'not_signed_in' })
  })
})

describe('with SERVER_URL set (strict CSRF)', () => {
  const SCHOOL = 'https://school.example.org'
  let savedCsrf: string[]
  beforeAll(() => {
    savedCsrf = [...fx.payload.config.csrf]
    fx.payload.config.csrf.push(SCHOOL)
  })
  afterAll(() => {
    fx.payload.config.csrf.splice(0, fx.payload.config.csrf.length, ...savedCsrf)
  })

  it('makes a key from the cookie alone, as Classroom Navigator’s server sends it', async () => {
    // What Payload does by itself, and so what the REST gate's rewrite is for.
    expect((await send('POST', MAKE, cookie(admin), { gate: false })).status).toBe(401)
    expect((await make()).status).toBe(201)
  })

  it('refuses a request another website sent', async () => {
    const browser = { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }
    expect((await send('POST', MAKE, { ...cookie(admin), ...browser })).status).toBe(401)
    expect(await storedKeys()).toEqual([])
  })
})
