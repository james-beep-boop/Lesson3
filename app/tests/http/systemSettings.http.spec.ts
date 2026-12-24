/**
 * Wire-level authorization for the `system-settings` global.
 *
 * ⚑ THIS FILE EXISTS BECAUSE ITS ABSENCE HID A REAL HOLE. Part 1 (#265) shipped
 * `access: { read: siteAdminOnly, update: siteAdminOnly }` alongside a design requiring password
 * re-authentication, a freshness token, an acknowledgement and provenance on every settings write — and
 * nothing checked whether the ordinary REST door was still open. It was: a Site Administrator could
 * `POST /api/globals/system-settings` — the verb Payload actually routes — and skip all four.
 *
 * ⚑ AND THE INTERVENING "FIX" DID NOT CLOSE IT. #266 added `admin: { hidden: true }`, which I described
 * as closing the contradiction. `globals/operations/update.js` never consults `admin.hidden` — it gates
 * on `executeAccess` alone — so hiding the global removed the admin FORM and left the API untouched. A
 * narrowed surface reported as a shut door, and only a wire test can tell those apart.
 *
 * So the assertion that matters here is the SITE ADMINISTRATOR's refusal. Every other role failing
 * proves ordinary access control works; the Site Administrator failing proves the Save endpoint is the
 * sole writer, which is the thing the whole ceremony rests on.
 *
 * HOW IT RUNS: like the rest of `tests/http` — a running app plus a seedable DB, MARK-tagged and
 * self-cleaning, over the real network at `E2E_BASE_URL`:
 *
 *   scripts/in-deps.sh --network lesson3_default --env-file .env \
 *     -e E2E_BASE_URL=http://app:3000 -- npm run test:http
 */
import { describe, it, beforeAll, afterAll, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'

import { clearLoginTargetBudget, drizzleOf, rowsOf } from '../helpers/db.js'
import { stillPendingAfterWindow, whileLockHeld } from '../helpers/rowLocks.js'
import { ADVISORY_LOCKS } from '../../src/lib/txDb.js'
import { termCorrectionsOf, termsInUse } from '../../src/lib/termDates.js'
import { TEST_SERVER_TODAY } from '../helpers/termDatesToday.js'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures.js'
import { login, url } from '../helpers/httpWire.js'
import type { SystemSetting, User } from '../../src/payload-types.js'

const ROLES: RoleKey[] = ['siteAdmin', 'subjectAdmin', 'editor', 'teacher']

let fx: RoleFixture
/**
 * ⚑ FIXTURE KEY IS NOT A USER TYPE. `editor` is the key `setupRoleFixture` uses; the user it names is a
 * **Teacher with editing access**. CLAUDE.md and SPEC §8 are explicit that "Editor" is not one of the
 * three types and must not appear as one in prose — and a test name IS prose: it is what a person reads
 * in a failure report. (It also read "a editor".)
 */
const LABEL: Record<'subjectAdmin' | 'editor' | 'teacher', string> = {
  subjectAdmin: 'Subject Administrator',
  editor: 'Teacher with editing access',
  teacher: 'Teacher',
}

const token: Record<string, string> = {}

const GLOBAL_URL = () => url('/api/globals/system-settings')

/**
 * ⚑ THE WRITE VERB IS `POST`, NOT `PATCH`. Measured against the running app: `POST` → 403,
 * `PATCH` → 404, `PUT` → 404. Payload routes a global update as POST, so a PATCH-based test probes a
 * route that does not exist — and would have "passed" the moment its expectation included 404, proving
 * nothing about authorization. Worth stating because PATCH is the natural guess (it is the verb the
 * `users` endpoints use, and what the earlier draft of this file assumed).
 */
async function request(method: 'GET' | 'POST', as?: RoleKey): Promise<{ status: number }> {
  const authToken = as ? token[as] : undefined
  if (as && !authToken) throw new Error(`no token for ${as} — fixture login did not complete`)

  const res = await fetch(GLOBAL_URL(), {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(authToken ? { Authorization: `JWT ${authToken}` } : {}),
    },
    ...(method === 'GET'
      ? {}
      : { body: JSON.stringify({ features: { publicLibraryLive: false } }) }),
  })
  return { status: res.status }
}

/** Read through the Local API, so the assertion cannot be fooled by a serialization quirk. */
async function storedFlag(): Promise<boolean | null | undefined> {
  const doc = await fx.payload.findGlobal({
    slug: 'system-settings',
    depth: 0,
    overrideAccess: true,
  })
  return (doc.features as { publicLibraryLive?: boolean | null } | undefined)?.publicLibraryLive
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  const tokens: string[] = []
  for (const k of ROLES) tokens.push(await login(fx.users[k].email, fx.password))
  ROLES.forEach((k, i) => (token[k] = tokens[i]!))
  // A known starting value, written on the trusted path (the Save endpoint cannot write this flag).
  await fx.payload.updateGlobal({
    slug: 'system-settings',
    data: { features: { publicLibraryLive: true } } as never,
    overrideAccess: true,
    user: fx.users.siteAdmin,
  })
})

afterAll(async () => {
  // Every Save re-authenticates through Payload's login, which spends the caller's `login` budget —
  // return exactly the rows this file spent (the limiter-spec convention, DECISIONS 2026-08-30).
  if (fx) await clearLoginTargetBudget(fx.payload, fx.users.siteAdmin.email.toLowerCase())
  await fx?.teardown()
})

describe('system-settings — the ordinary write door is shut', () => {
  /**
   * ⚑ THE CASE THIS FILE IS FOR. Not "a Teacher cannot write settings" — obviously — but "the person
   * who legitimately administers everything still cannot write them THIS WAY", because the write has to
   * carry the re-authentication and freshness check that only the Save endpoint asks for.
   */
  it('refuses a Site Administrator writing the global directly, and changes nothing', async () => {
    const before = await storedFlag()
    const res = await request('POST', 'siteAdmin')
    expect(
      res.status,
      'a Site Administrator must not write settings through the ordinary door',
    ).toBe(403)
    expect(await storedFlag(), 'the refused write must not have landed').toBe(before)
  })

  for (const role of ['subjectAdmin', 'editor', 'teacher'] as const) {
    it(`refuses a ${LABEL[role]} writing the global`, async () => {
      expect((await request('POST', role)).status).toBe(403)
    })
  }

  it('refuses an unauthenticated write', async () => {
    // 401 or 403 depending on how Payload frames an anonymous denial; either is a refusal, and pinning
    // the exact code here would test Payload rather than this boundary. ⚑ NOT 404 — a 404 would mean
    // the verb is unrouted and the test is probing nothing (see the note on `request`).
    expect([401, 403]).toContain((await request('POST')).status)
  })
})

describe('system-settings — reads stay Site-Admin-only', () => {
  it('lets a Site Administrator read it', async () => {
    expect((await request('GET', 'siteAdmin')).status).toBe(200)
  })

  for (const role of ['subjectAdmin', 'editor', 'teacher'] as const) {
    it(`refuses a ${LABEL[role]} reading it`, async () => {
      expect((await request('GET', role)).status).toBe(403)
    })
  }

  it('refuses an unauthenticated read', async () => {
    expect([401, 403]).toContain((await request('GET')).status)
  })
})

// ─── The Save endpoint: the sole writer ────────────────────────────────────────────────────────────

const SAVE_URL = () => url('/api/globals/system-settings/save')

interface SaveResult {
  status: number
  body: { errors?: { message?: string }[]; updatedAt?: string } | null
}

/** POST a Save as `authToken` (or anonymously). */
async function save(authToken: string | undefined, body: unknown): Promise<SaveResult> {
  const res = await fetch(SAVE_URL(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authToken ? { Authorization: `JWT ${authToken}` } : {}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json().catch(() => null)) as SaveResult['body'] }
}

interface Stored {
  document: SystemSetting
  updatedAt: string
  forumEnabled: boolean
  forumChange?: { enabled?: boolean | null; changedBy?: unknown }
}

/** The stored state, read through the Local API so a serialization quirk cannot fool the assertion. */
async function stored(): Promise<Stored> {
  const doc = await fx.payload.findGlobal({
    slug: 'system-settings',
    depth: 0,
    overrideAccess: true,
  })
  return {
    document: doc,
    updatedAt: doc.updatedAt!,
    // Normalised the way the reader does (`=== true`), so every call site can say `!before.forumEnabled`.
    forumEnabled: doc.features?.forumEnabled === true,
    forumChange: doc.flagChanges?.find((r) => r.flag === 'forumEnabled'),
  }
}

/** A valid Save body that flips `forumEnabled` against `state`'s token; `overrides` replace any part. */
const bodyFor = (state: Stored, overrides: Record<string, unknown> = {}) => ({
  changes: { forumEnabled: !state.forumEnabled },
  password: fx.password,
  expectedUpdatedAt: state.updatedAt,
  ...overrides,
})

/**
 * Save, expect `status`, and prove NOTHING changed — the whole stored state, not just `updatedAt`.
 * Returns the response so a caller can also check its message.
 */
async function expectRefused(
  authToken: string | undefined,
  status: number,
  overrides: Record<string, unknown> = {},
): Promise<SaveResult> {
  const before = await stored()
  const res = await save(authToken, bodyFor(before, overrides))
  expect(res.status, messageOf(res)).toBe(status)
  expect(await stored(), 'a refused Save must write nothing').toEqual(before)
  return res
}

/** The account's live sessions — the password check must leave them exactly as it found them. */
async function sessionIds(userId: number): Promise<string[]> {
  const rows = rowsOf<{ id: string }>(
    await drizzleOf(fx.payload).execute(
      sql`SELECT id FROM users_sessions WHERE _parent_id = ${userId} ORDER BY id`,
    ),
  )
  return rows.map((r) => r.id)
}

const messageOf = (r: SaveResult) => r.body?.errors?.[0]?.message ?? ''

describe('Save endpoint — who may call it', () => {
  it('refuses an unauthenticated Save of the confirmation setting, and writes nothing', async () => {
    await expectRefused(undefined, 401, { changes: { emailConfirmation: true } })
  })

  for (const role of ['subjectAdmin', 'editor', 'teacher'] as const) {
    it(`refuses a ${LABEL[role]}, even with their own correct password, and writes nothing`, async () => {
      await expectRefused(token[role], 403, { changes: { emailConfirmation: true } })
    })
  }
})

describe('Save endpoint — a Site Administrator', () => {
  it('saves administrator approval and records who changed it', async () => {
    const before = await stored()
    try {
      await fx.payload.updateGlobal({
        slug: 'system-settings',
        data: { features: { emailConfirmation: true } },
      })
      const result = await save(
        token.siteAdmin,
        bodyFor(await stored(), { changes: { emailConfirmation: false } }),
      )
      expect(result.status, messageOf(result)).toBe(200)
      const after = (await stored()).document
      expect(after.features?.emailConfirmation).toBe(false)
      expect(after.flagChanges).toContainEqual(
        expect.objectContaining({
          flag: 'emailConfirmation',
          enabled: false,
          changedBy: fx.users.siteAdmin.id,
          changedAt: expect.any(String),
        }),
      )
    } finally {
      await fx.payload.updateGlobal({
        slug: 'system-settings',
        data: { features: before.document.features },
      })
    }
  })

  /**
   * ⚑ THE OTHER HALF OF THE PAIR. The first describe proves this same Site Administrator cannot write
   * the global through the ordinary door; this proves the Save is the door that works — with provenance
   * naming them, and without leaving a session behind from the password check.
   */
  it('saves a flag, stamps provenance with the real actor, and leaves sessions as found', async () => {
    const admin = fx.users.siteAdmin
    const before = await stored()
    const sessionsBefore = await sessionIds(admin.id)

    const res = await save(token.siteAdmin, bodyFor(before))
    expect(res.status, messageOf(res)).toBe(200)

    const after = await stored()
    expect(after.forumEnabled).toBe(!before.forumEnabled)
    expect(after.updatedAt).toBe(res.body?.updatedAt)
    expect(after.forumChange?.enabled).toBe(!before.forumEnabled)
    expect(after.forumChange?.changedBy).toBe(admin.id)
    expect(
      await sessionIds(admin.id),
      'the re-authentication login must revoke the session it minted',
    ).toEqual(sessionsBefore)

    // Put it back, through the same door.
    expect((await save(token.siteAdmin, bodyFor(after))).status).toBe(200)
  })

  it('refuses a wrong password with 401, and writes nothing', async () => {
    const res = await expectRefused(token.siteAdmin, 401, { password: 'not-the-password' })
    expect(messageOf(res)).toBe('That password is not correct.')
  })

  it('refuses a stale freshness token with 409, and writes nothing', async () => {
    const { updatedAt } = await stored()
    await expectRefused(token.siteAdmin, 409, {
      expectedUpdatedAt: new Date(Date.parse(updatedAt) - 60_000).toISOString(),
    })
  })

  it('refuses the stored-but-unsaveable public-library flag, and writes nothing', async () => {
    await expectRefused(token.siteAdmin, 400, { changes: { publicLibraryLive: false } })
  })

  it('refuses an oversized body before reading it', async () => {
    const res = await save(token.siteAdmin, JSON.stringify({ padding: 'x'.repeat(64 * 1024) }))
    expect(res.status).toBe(413)
  })

  /**
   * ⚑ THE SETTINGS LOCK MAKES A SAVE *WAIT*, asserted directly — the `officialPointerLock.int.spec.ts`
   * pattern (`tests/helpers/rowLocks.ts`).
   *
   * ⚑ A RACE OF TWO REAL SAVES DOES NOT TEST THIS, and the first version of this case was one. It fired
   * two Saves with the same token and expected one 200 and one 409 — and stayed GREEN with the lock
   * removed: each Save's re-authentication login writes the same user row, so the two requests queued
   * behind each other before either reached the compare, and the second always saw the first's write.
   * It was measuring the login, not the lock (mutation-tested 2026-10-09). So: hold the lock from an
   * independent transaction, prove a Save blocks on it, change the settings underneath it, release —
   * and the Save must then refuse with 409 rather than write over a change it never saw. Without the
   * lock it completes inside the window with a 200, and both assertions fail.
   */
  it('makes a Save wait on the settings lock, then refuse a change made while it waited', async () => {
    const before = await stored()
    const { classifier, key } = ADVISORY_LOCKS.systemSettings
    let saving!: Promise<SaveResult>
    let blocked = false

    await whileLockHeld(
      fx.payload,
      sql`SELECT pg_advisory_xact_lock(${classifier}, ${key})`,
      async () => {
        saving = save(token.siteAdmin, bodyFor(before))
        blocked = await stillPendingAfterWindow(saving)
        // Another administrator's change lands while the Save is waiting.
        await fx.payload.updateGlobal({
          slug: 'system-settings',
          data: { features: { forumEnabled: before.forumEnabled } } as never,
          overrideAccess: true,
          user: fx.users.siteAdmin,
        })
      },
    )

    expect(
      blocked,
      'the Save must block on the settings lock rather than compare a stale read',
    ).toBe(true)
    const res = await saving
    expect(res.status, messageOf(res)).toBe(409)
    expect((await stored()).forumEnabled).toBe(before.forumEnabled)
  }, 30_000)
})

describe('Save endpoint — Advanced tools (2026-10-20)', () => {
  const advanced = async () => {
    const doc = await fx.payload.findGlobal({
      slug: 'system-settings',
      depth: 0,
      overrideAccess: true,
    })
    return {
      enabled: doc.features?.advancedTools === true,
      change: doc.flagChanges?.find((r) => r.flag === 'advancedTools'),
    }
  }

  it('refuses everyone but a Site Administrator, and writes nothing', async () => {
    await expectRefused(undefined, 401, { changes: { advancedTools: true } })
    for (const role of ['subjectAdmin', 'editor', 'teacher'] as const) {
      await expectRefused(token[role], 403, { changes: { advancedTools: true } })
    }
    await expectRefused(token.siteAdmin, 401, {
      changes: { advancedTools: true },
      password: 'not-the-password',
    })
  })

  it('a Site Administrator switches it, with provenance, leaving Discussions and its history untouched', async () => {
    const before = await stored()
    const was = await advanced()
    const res = await save(token.siteAdmin, {
      changes: { advancedTools: !was.enabled },
      password: fx.password,
      expectedUpdatedAt: before.updatedAt,
    })
    expect(res.status, messageOf(res)).toBe(200)
    const now = await advanced()
    expect(now.enabled).toBe(!was.enabled)
    expect(now.change?.enabled).toBe(!was.enabled)
    expect(now.change?.changedBy).toBe(fx.users.siteAdmin.id)
    const after = await stored()
    expect(after.forumEnabled).toBe(before.forumEnabled)
    expect(after.forumChange).toEqual(before.forumChange)
    // Put it back, through the same door.
    expect(
      (
        await save(token.siteAdmin, {
          changes: { advancedTools: was.enabled },
          password: fx.password,
          expectedUpdatedAt: after.updatedAt,
        })
      ).status,
    ).toBe(200)
  })
})

describe('Save endpoint — Offline or Online school (issue 897)', () => {
  const online = async () => {
    const doc = await fx.payload.findGlobal({
      slug: 'system-settings',
      depth: 0,
      overrideAccess: true,
    })
    return {
      value: doc.features?.onlineSchool === true,
      change: doc.flagChanges?.find((r) => r.flag === 'onlineSchool'),
    }
  }

  it('refuses everyone but a Site Administrator, and writes nothing', async () => {
    await expectRefused(undefined, 401, { changes: { onlineSchool: true } })
    for (const role of ['subjectAdmin', 'editor', 'teacher'] as const) {
      await expectRefused(token[role], 403, { changes: { onlineSchool: true } })
    }
    await expectRefused(token.siteAdmin, 400, { changes: { onlineSchool: 'online' } })
  })

  it('a Site Administrator changes it, with provenance, leaving the other switches as they were', async () => {
    const before = await stored()
    const was = await online()
    const res = await save(token.siteAdmin, {
      changes: { onlineSchool: !was.value },
      password: fx.password,
      expectedUpdatedAt: before.updatedAt,
    })
    expect(res.status, messageOf(res)).toBe(200)
    const now = await online()
    expect(now.value).toBe(!was.value)
    expect(now.change?.changedBy).toBe(fx.users.siteAdmin.id)
    const after = await stored()
    expect(after.forumEnabled).toBe(before.forumEnabled)
    expect(after.document.features?.advancedTools).toBe(before.document.features?.advancedTools)
    expect(
      (
        await save(token.siteAdmin, {
          changes: { onlineSchool: was.value },
          password: fx.password,
          expectedUpdatedAt: after.updatedAt,
        })
      ).status,
    ).toBe(200)
  })
})

describe('Save endpoint — Classroom Navigator is installed on this server (issue 1088)', () => {
  const installed = async () => {
    const doc = await fx.payload.findGlobal({
      slug: 'system-settings',
      depth: 0,
      overrideAccess: true,
    })
    return {
      value: doc.features?.classroomManager === true,
      change: doc.flagChanges?.find((r) => r.flag === 'classroomManager'),
    }
  }

  it('refuses everyone but a Site Administrator, and writes nothing', async () => {
    await expectRefused(undefined, 401, { changes: { classroomManager: false } })
    for (const role of ['subjectAdmin', 'editor', 'teacher'] as const) {
      await expectRefused(token[role], 403, { changes: { classroomManager: false } })
    }
    await expectRefused(token.siteAdmin, 400, { changes: { classroomManager: 'no' } })
  })

  it('a Site Administrator turns it off and on, with provenance, leaving the other switches', async () => {
    // Both Saves re-authenticate. Give this case its own fixture budget, so the cases after it keep
    // the sign-in budget they had before it was added (as for the school address below).
    await clearLoginTargetBudget(fx.payload, fx.users.siteAdmin.email.toLowerCase())
    const before = await stored()
    const was = await installed()
    const res = await save(token.siteAdmin, {
      changes: { classroomManager: !was.value },
      password: fx.password,
      expectedUpdatedAt: before.updatedAt,
    })
    expect(res.status, messageOf(res)).toBe(200)
    expect(
      (res.body as { features?: { classroomManager?: unknown } }).features?.classroomManager,
    ).toBe(!was.value)
    const now = await installed()
    expect(now.value).toBe(!was.value)
    expect(now.change?.changedBy).toBe(fx.users.siteAdmin.id)
    const after = await stored()
    expect(after.forumEnabled).toBe(before.forumEnabled)
    expect(after.document.features?.onlineSchool).toBe(before.document.features?.onlineSchool)
    expect(
      (
        await save(token.siteAdmin, {
          changes: { classroomManager: was.value },
          password: fx.password,
          expectedUpdatedAt: after.updatedAt,
        })
      ).status,
    ).toBe(200)
  })
})

describe('Save endpoint — permissions changed while waiting', () => {
  for (const change of ['demoted', 'disabled', 'deleted'] as const) {
    it(`refuses an administrator ${change} while the Save waits, and writes nothing`, async () => {
      const admin = await createUserVerified(fx.payload, {
        email: `${MARK}waiting-${change}-admin@example.test`.toLowerCase(),
        name: `${MARK}Waiting Admin`,
        password: fx.password,
        roles: ['siteAdmin'],
      })
      let deleted = false
      try {
        const adminToken = await login(admin.email, fx.password)
        const before = await stored()
        const { classifier, key } = ADVISORY_LOCKS.systemSettings
        let saving!: Promise<SaveResult>
        await whileLockHeld(
          fx.payload,
          sql`SELECT pg_advisory_xact_lock(${classifier}, ${key})`,
          async () => {
            saving = save(adminToken, bodyFor(before))
            expect(await stillPendingAfterWindow(saving)).toBe(true)
            if (change === 'deleted') {
              await fx.payload.delete({
                collection: 'users',
                id: admin.id,
                overrideAccess: true,
                user: fx.users.siteAdmin,
              })
              deleted = true
            } else {
              await fx.payload.update({
                collection: 'users',
                id: admin.id,
                data: change === 'demoted' ? { roles: [] } : { signInDisabled: true, sessions: [] },
                overrideAccess: true,
                user: fx.users.siteAdmin,
              })
            }
          },
        )
        const res = await saving
        expect(res.status, messageOf(res)).toBe(403)
        expect(await stored(), 'a revoked administrator must not change settings').toEqual(before)
      } finally {
        await clearLoginTargetBudget(fx.payload, admin.email.toLowerCase())
        if (!deleted) await deleteUserFixture(fx.payload, admin.id)
      }
    }, 30_000)
  }
})

describe('Save endpoint — the password check is not a guessing oracle', () => {
  // Reauthentication retains client+target throttling without creating a victim-wide lock.
  let checked: User | undefined

  afterAll(async () => {
    if (!checked) return
    await clearLoginTargetBudget(fx.payload, checked.email.toLowerCase())
    await deleteUserFixture(fx.payload, checked.id)
  })

  it('keeps password checks bounded without locking the account after five wrong attempts', async () => {
    checked = await createUserVerified(fx.payload, {
      email: `${MARK}reauth-admin@example.test`.toLowerCase(),
      name: `${MARK}Reauth Admin`,
      password: fx.password,
      roles: ['siteAdmin'],
    })
    const checkedToken = await login(checked.email, fx.password)

    for (let i = 0; i < 5; i++) {
      await expectRefused(checkedToken, 401, { password: 'wrong' })
    }
    const current = await stored()
    const res = await save(checkedToken, bodyFor(current))
    expect(res.status, messageOf(res)).toBe(200)
    const refreshed = await fx.payload.findByID({
      collection: 'users',
      id: checked.id,
      overrideAccess: true,
      showHiddenFields: true,
    })
    expect(refreshed.lockUntil).toBeNull()
    expect(refreshed.loginAttempts).toBe(0)

    const target = createHash('sha256').update(checked.email.toLowerCase()).digest('hex')
    await drizzleOf(fx.payload).execute(sql`
      UPDATE rate_limit_counters SET count=${Number(process.env.RATE_LIMIT_LOGIN_MAX) || 20}
      WHERE bucket_key LIKE ${`login:%:${target}`}`)
    await expectRefused(checkedToken, 429)
  })
})

describe('School name — the password-confirmed Save remains the only HTTP writer', () => {
  it('refuses anonymous and non-administrator writes before changing the name', async () => {
    await expectRefused(undefined, 401, { changes: { schoolName: 'Unwanted school' } })
    for (const role of ['teacher', 'editor', 'subjectAdmin'] as const) {
      await expectRefused(token[role], 403, {
        changes: { schoolName: 'Unwanted school' },
        password: fx.password,
      })
    }
  })
  it('refuses invalid names and a wrong password without writing', async () => {
    for (const schoolName of [
      'x'.repeat(81),
      'School\nName',
      'School\u0000Name',
      'School\u0085Name',
    ]) {
      await expectRefused(token.siteAdmin, 400, { changes: { schoolName } })
    }
    await expectRefused(token.siteAdmin, 401, {
      changes: { schoolName: 'A valid school' },
      password: 'incorrect-password',
    })
  })
  it('trims and saves the name, preserves flags and their provenance, rejects stale edits, and clears it', async () => {
    const before = await stored()
    const res = await save(
      token.siteAdmin,
      bodyFor(before, { changes: { schoolName: '  Kisumu Boys High School  ' } }),
    )
    expect(res.status, messageOf(res)).toBe(200)
    const after = await stored()
    expect(after.document.schoolName).toBe('Kisumu Boys High School')
    expect(after.document.features).toEqual(before.document.features)
    expect(after.document.flagChanges).toEqual(before.document.flagChanges)
    await expectRefused(token.siteAdmin, 409, {
      changes: { schoolName: 'Stale school' },
      expectedUpdatedAt: before.updatedAt,
    })
    const clear = await save(token.siteAdmin, bodyFor(after, { changes: { schoolName: '' } }))
    expect(clear.status, messageOf(clear)).toBe(200)
    expect((await stored()).document.schoolName).toBe('')
  })
})

describe('ARES school code corrections', () => {
  it('requires a Site Administrator and their password', async () => {
    const changes = { aresSchoolCode: 'ARES-S0035' }
    await expectRefused(undefined, 401, { changes })
    await expectRefused(token.teacher, 403, { changes })
    await expectRefused(token.subjectAdmin, 403, { changes })
    await expectRefused(token.siteAdmin, 401, { changes, password: 'incorrect-password' })
  })

  it('refuses invalid codes and edits to the setup record', async () => {
    for (const aresSchoolCode of ['ARES-0035', 'S0035', '']) {
      await expectRefused(token.siteAdmin, 400, { changes: { aresSchoolCode } })
    }
    await expectRefused(token.siteAdmin, 400, { changes: { setupBy: fx.users.teacher.id } })
    await expectRefused(token.siteAdmin, 400, { changes: { setupAt: new Date().toISOString() } })
  })

  it('saves a normalized correction and preserves the setup record and Installation ID', async () => {
    const before = await stored()
    try {
      const res = await save(
        token.siteAdmin,
        bodyFor(before, { changes: { aresSchoolCode: '  ares-s0035  ' } }),
      )
      expect(res.status, messageOf(res)).toBe(200)
      expect(res.body).toMatchObject({ aresSchoolCode: 'ARES-S0035' })
      const { document } = await stored()
      expect(document).toMatchObject({
        aresSchoolCode: 'ARES-S0035',
        setupBy: before.document.setupBy,
        setupAt: before.document.setupAt,
        installationId: before.document.installationId,
        schoolName: before.document.schoolName,
      })
      await expectRefused(token.siteAdmin, 409, {
        changes: { aresSchoolCode: 'ARES-S0036' },
        expectedUpdatedAt: before.updatedAt,
      })
    } finally {
      await fx.payload.updateGlobal({
        slug: 'system-settings',
        data: { aresSchoolCode: before.document.aresSchoolCode },
      })
    }
  })
})

describe('School address for teachers (issue 979)', () => {
  const HINT =
    'Enter the address teachers type to open Content Manager, for example http://ares.local:3001'

  it('refuses signed out (401) and every other user type (403), and writes nothing', async () => {
    const changes = { schoolAddress: 'http://ares.local:3001' }
    await expectRefused(undefined, 401, { changes })
    for (const role of ['subjectAdmin', 'editor', 'teacher'] as const) {
      await expectRefused(token[role], 403, { changes })
    }
  })

  it('refuses an address that is not an origin with 400 and the hint, and writes nothing', async () => {
    for (const schoolAddress of [
      'ares.local',
      'ftp://x',
      'http://x/path',
      'http://x?a=1',
      'javascript:alert(1)',
    ]) {
      const res = await expectRefused(token.siteAdmin, 400, { changes: { schoolAddress } })
      expect(messageOf(res), schoolAddress).toBe(HINT)
    }
  })

  it('a Site Administrator saves it normalised, leaving the rest, and clears it', async () => {
    // Both Saves re-authenticate. Give this case its own fixture budget, as with term dates below.
    await clearLoginTargetBudget(fx.payload, fx.users.siteAdmin.email)
    const before = await stored()
    try {
      const res = await save(
        token.siteAdmin,
        bodyFor(before, { changes: { schoolAddress: ' HTTP://ARES.local:3001/ ' } }),
      )
      expect(res.status, messageOf(res)).toBe(200)
      expect(res.body).toMatchObject({ schoolAddress: 'http://ares.local:3001' })
      const after = await stored()
      expect(after.document.schoolAddress).toBe('http://ares.local:3001')
      expect(after.document.schoolName).toBe(before.document.schoolName)
      expect(after.document.features).toEqual(before.document.features)

      const clear = await save(token.siteAdmin, bodyFor(after, { changes: { schoolAddress: '' } }))
      expect(clear.status, messageOf(clear)).toBe(200)
      expect(clear.body).toMatchObject({ schoolAddress: '' })
      expect((await stored()).document.schoolAddress ?? null).toBeNull()
    } finally {
      await fx.payload.updateGlobal({
        slug: 'system-settings',
        data: { schoolAddress: before.document.schoolAddress ?? null },
      })
    }
  })
})

describe('Term dates (issue 878): only a Site Administrator changes them, through the Save', () => {
  // ⚑ The test server's today for these rules is fixed (`TEST_SERVER_TODAY`, Mon 15 Feb 2027), so
  // these saves mean the same whatever the real date. Term 3, 2027 is still to come: it may close a
  // week early.
  const target = termsInUse().find((term) => term.key === '2027-T3')!
  const correction = { year: 2027, term: 3, start: '2027-08-30', end: '2027-10-29' }
  const change = { changes: { termCorrections: [correction] } }

  // Each Save below re-authenticates; start from a fresh login budget rather than the rest of the file's.
  beforeAll(() => clearLoginTargetBudget(fx.payload, fx.users.siteAdmin.email.toLowerCase()))

  it('refuses signed out (401), every other user type (403), and a wrong password (401)', async () => {
    await expectRefused(undefined, 401, change)
    for (const role of ['subjectAdmin', 'editor', 'teacher'] as const) {
      await expectRefused(token[role], 403, change)
    }
    await expectRefused(token.siteAdmin, 401, { ...change, password: 'not-the-password' })
  })

  it('refuses, with 400, a term that has ended, a first day that has come, and dates out of order', async () => {
    // The server's today is fixed: Term 1, 2027 opened on 4 January, before it.
    const started = await expectRefused(token.siteAdmin, 400, {
      changes: {
        termCorrections: [{ year: 2027, term: 1, start: '2027-01-11', end: '2027-04-02' }],
      },
    })
    expect(messageOf(started), `the test server's today must be ${TEST_SERVER_TODAY}`).toBe(
      'Term 1, 2027 has started, so its first day can no longer be changed.',
    )
    const ended = { year: 2026, term: 1, start: '2026-01-05', end: '2026-03-27' }
    const res = await expectRefused(token.siteAdmin, 400, {
      changes: { termCorrections: [ended] },
    })
    expect(messageOf(res)).toBe('Term 1, 2026 has ended, so its dates can no longer be changed.')
    await expectRefused(token.siteAdmin, 400, {
      changes: {
        termCorrections: [{ ...correction, start: correction.end, end: correction.start }],
      },
    })
  })

  it('a Site Administrator saves a correction, which wins over the shipped date, and removes it', async () => {
    const before = await stored()
    try {
      const res = await save(token.siteAdmin, bodyFor(before, change))
      expect(res.status, messageOf(res)).toBe(200)
      const after = (await stored()).document
      expect(termCorrectionsOf(after.termCorrections)).toEqual([correction])
      expect(after.features).toEqual(before.document.features)
      const inUse = termsInUse(after.termCorrections).find((term) => term.key === target.key)!
      expect(inUse).toMatchObject({ end: correction.end, corrected: true })
      expect(inUse.ministry.end).toBe(target.end)

      // Back to the Ministry dates, through the same door.
      const back = await save(
        token.siteAdmin,
        bodyFor(await stored(), { changes: { termCorrections: [] } }),
      )
      expect(back.status, messageOf(back)).toBe(200)
      expect((await stored()).document.termCorrections).toEqual([])
    } finally {
      await fx.payload.updateGlobal({
        slug: 'system-settings',
        data: { termCorrections: before.document.termCorrections ?? [] },
        overrideAccess: true,
      })
    }
  })
})
