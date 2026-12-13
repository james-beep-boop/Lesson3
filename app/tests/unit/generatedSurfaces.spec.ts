/**
 * Access on surfaces Payload GENERATES (access/generatedSurfaces.ts) — DB-free.
 *
 * The job-statistics global never appears in `payload.config.ts`; Payload adds it during sanitization
 * with any-signed-in-user read AND write (audit F-C22-001, 2026-10-24). These assertions run against
 * the BUILT config, the object every consumer receives, so they fail the moment the post-build policy
 * is unwired, the slug moves in a Payload upgrade, or a role gains a write. The wire-level proof is
 * tests/http/jobStatsGlobal.http.spec.ts; that the scheduler still writes is
 * tests/int/jobStatsScheduling.int.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import type { SanitizedConfig } from 'payload'

import {
  JOB_STATS_GLOBAL_SLUG,
  PREFERENCES_SLUG,
  applyGeneratedSurfacePolicy,
  noApiWrites,
} from '../../src/access/generatedSurfaces'
import {
  LOCKABLE_COLLECTIONS,
  LOCKED_DOCUMENTS_SLUG,
  lockCreate,
  lockDelete,
  lockRead,
  lockUpdate,
} from '../../src/access/lockedDocuments'
import { siteAdminOnly } from '../../src/access'

// Synthetic users, one per user type plus the editing-access capability (SPEC §8).
const ACTORS = {
  anonymous: null,
  teacher: { id: 1, collection: 'users', roles: [], assignments: [] },
  'teacher with editing access': {
    id: 2,
    collection: 'users',
    roles: [],
    assignments: [{ subjectGrade: 10, role: 'editor' }],
  },
  'subject-grade administrator': {
    id: 3,
    collection: 'users',
    roles: [],
    assignments: [{ subjectGrade: 10, role: 'subjectAdmin' }],
  },
  'site administrator': { id: 4, collection: 'users', roles: ['siteAdmin'], assignments: [] },
} as const

type AccessFn = (args: { req: { user: unknown } }) => unknown
const call = (fn: unknown, user: unknown) => (fn as AccessFn)({ req: { user } })

// Importing the whole Payload config takes ~1–2 s and has crossed vitest's 5 s default under parallel
// load (see expireEditRecoveryTask.spec.ts), hence the longer timeout.
const builtJobStats = async () => {
  const config = await (await import('../../src/payload.config')).default
  return config.globals.find((global) => global.slug === JOB_STATS_GLOBAL_SLUG)
}

describe('job-statistics global on the built config', () => {
  it('still exists under the expected slug', { timeout: 30_000 }, async () => {
    expect(
      await builtJobStats(),
      'missing ⇒ a Payload upgrade renamed it; boot would refuse',
    ).toBeDefined()
  })

  it('refuses every API write, Site Administrator included', { timeout: 30_000 }, async () => {
    const global = await builtJobStats()
    expect(global?.access.update).toBe(noApiWrites)
    for (const [label, user] of Object.entries(ACTORS)) {
      expect(call(global?.access.update, user), `${label} must not write`).toBe(false)
    }
  })

  it('is readable by Site Administrators only', { timeout: 30_000 }, async () => {
    const global = await builtJobStats()
    expect(global?.access.read).toBe(siteAdminOnly)
    for (const [label, user] of Object.entries(ACTORS)) {
      expect(call(global?.access.read, user), `${label} read`).toBe(label === 'site administrator')
    }
  })
})

describe('applyGeneratedSurfacePolicy', () => {
  const fakeConfig = (
    globals: { slug: string; access: Record<string, unknown> }[],
    scheduling = true,
    collections: { slug: string; access: Record<string, unknown> }[] = [
      { slug: LOCKED_DOCUMENTS_SLUG, access: {} },
      { slug: PREFERENCES_SLUG, access: {} },
    ],
  ) => ({ collections, globals, jobs: { scheduling } }) as unknown as SanitizedConfig

  it('fails closed when the lock collection is missing', () => {
    expect(() =>
      applyGeneratedSurfacePolicy(
        fakeConfig([{ slug: JOB_STATS_GLOBAL_SLUG, access: {} }], true, [
          { slug: PREFERENCES_SLUG, access: {} },
        ]),
      ),
    ).toThrow(LOCKED_DOCUMENTS_SLUG)
  })

  it('fails closed when the preferences collection is missing', () => {
    expect(() =>
      applyGeneratedSurfacePolicy(
        fakeConfig([{ slug: JOB_STATS_GLOBAL_SLUG, access: {} }], true, [
          { slug: LOCKED_DOCUMENTS_SLUG, access: {} },
        ]),
      ),
    ).toThrow(PREFERENCES_SLUG)
  })

  it('wraps the preference gates once, however often it runs', async () => {
    const read = () => ({ id: { exists: true } })
    const handler = async () => new Response(null, { status: 204 })
    const preferences = {
      slug: PREFERENCES_SLUG,
      access: { read },
      endpoints: [{ path: '/:key', method: 'get', handler }],
    }
    const config = fakeConfig([{ slug: JOB_STATS_GLOBAL_SLUG, access: {} }], true, [
      { slug: LOCKED_DOCUMENTS_SLUG, access: {} },
      preferences,
    ])
    applyGeneratedSurfacePolicy(config)
    const [wrappedRead, wrappedHandler] = [
      preferences.access.read,
      preferences.endpoints[0].handler,
    ]
    applyGeneratedSurfacePolicy(config)
    expect(preferences.access.read).toBe(wrappedRead)
    expect(preferences.endpoints[0].handler).toBe(wrappedHandler)
    expect(call(wrappedRead, ACTORS.teacher)).toEqual(read())
    expect(call(wrappedRead, { id: 1, collection: 'students' })).toBe(false)
  })

  it('fails closed when scheduling is on but the global is missing', () => {
    expect(() => applyGeneratedSurfacePolicy(fakeConfig([]))).toThrow(JOB_STATS_GLOBAL_SLUG)
  })

  it('is a no-op when nothing is scheduled (Payload generates no global then)', () => {
    const config = fakeConfig([], false)
    expect(applyGeneratedSurfacePolicy(config)).toBe(config)
  })

  it('is idempotent and leaves unrelated globals alone', () => {
    const other = { slug: 'system-settings', access: { read: siteAdminOnly } }
    const config = fakeConfig([{ slug: JOB_STATS_GLOBAL_SLUG, access: {} }, other])
    applyGeneratedSurfacePolicy(applyGeneratedSurfacePolicy(config))
    expect(config.globals[0].access).toMatchObject({ read: siteAdminOnly, update: noApiWrites })
    expect(other.access).toEqual({ read: siteAdminOnly })
  })
})

// Audit F-C22-002; DECISIONS 2026-10-24 "Native document locks". The wire proof is
// tests/http/lockedDocuments.http.spec.ts.
describe('native lock collection on the built config', () => {
  const built = async () => await (await import('../../src/payload.config')).default
  const builtLocks = async () =>
    (await built()).collections.find((collection) => collection.slug === LOCKED_DOCUMENTS_SLUG)

  it('carries the lock rules', { timeout: 30_000 }, async () => {
    const locks = await builtLocks()
    expect(locks, 'missing ⇒ a Payload upgrade renamed it; boot would refuse').toBeDefined()
    expect(locks?.access).toMatchObject({
      create: lockCreate,
      read: lockRead,
      update: lockUpdate,
      delete: lockDelete,
    })
  })

  it('refuses every API create, Site Administrator included', { timeout: 30_000 }, async () => {
    const locks = await builtLocks()
    for (const [label, user] of Object.entries(ACTORS)) {
      expect(call(locks?.access.create, user), `${label} must not create`).toBe(false)
    }
  })

  it('lets every signed-in user read locks, so peer warnings keep working', async () => {
    for (const [label, user] of Object.entries(ACTORS)) {
      expect(Boolean(call(lockRead, user)), `${label} read`).toBe(label !== 'anonymous')
    }
  })

  it(
    'locks exactly the four collections edited in the admin form',
    { timeout: 30_000 },
    async () => {
      const config = await built()
      const lockable = config.collections
        .filter((collection) => collection.lockDocuments !== false)
        .map((collection) => collection.slug)
      expect(lockable.sort()).toEqual([...LOCKABLE_COLLECTIONS].sort())
      const document = (await builtLocks())?.fields.find(
        (field) => 'name' in field && field.name === 'document',
      ) as { relationTo?: string[] } | undefined
      expect(document?.relationTo?.slice().sort()).toEqual([...LOCKABLE_COLLECTIONS].sort())
    },
  )

  it('does not lock the system-settings global', { timeout: 30_000 }, async () => {
    const settings = (await built()).globals.find((global) => global.slug === 'system-settings')
    expect(settings?.lockDocuments).toBe(false)
  })
})

// Issue 834. The signed-out half for a non-staff login is proven by
// tests/unit/nonStaffLoginSignedOut.spec.ts (it sweeps this collection too); the wire proof is
// tests/int/nonStaffLogin.int.spec.ts.
describe('preferences collection on the built config', () => {
  const builtPreferences = async () =>
    (await (await import('../../src/payload.config')).default).collections.find(
      (collection) => collection.slug === PREFERENCES_SLUG,
    )

  it('still gives staff their own rows, exactly as Payload does', { timeout: 30_000 }, async () => {
    const preferences = await builtPreferences()
    const own = {
      and: [{ 'user.value': { equals: 1 } }, { 'user.relationTo': { equals: 'users' } }],
    }
    for (const op of ['read', 'update', 'delete'] as const) {
      expect(call(preferences?.access[op], ACTORS.teacher), op).toEqual(own)
      expect(call(preferences?.access[op], ACTORS.anonymous), op).toBe(false)
    }
    expect(call(preferences?.access.create, ACTORS.teacher)).toBe(true)
    expect(call(preferences?.access.create, ACTORS.anonymous)).toBe(false)
  })

  it('refuses a login from any other collection', { timeout: 30_000 }, async () => {
    const preferences = await builtPreferences()
    const ops = Object.entries(preferences?.access ?? {}).filter(([, fn]) => fn instanceof Function)
    expect(ops.map(([op]) => op)).toEqual(expect.arrayContaining(['create', 'read', 'update']))
    for (const collection of ['students', undefined]) {
      for (const [op, fn] of ops) {
        expect(call(fn, { id: 1, collection, roles: ['siteAdmin'] }), `${collection} ${op}`).toBe(
          false,
        )
      }
    }
  })
})
