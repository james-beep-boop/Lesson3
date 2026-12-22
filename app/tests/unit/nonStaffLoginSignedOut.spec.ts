/**
 * A login from any auth collection other than `users` is signed out EVERYWHERE a person enters the
 * app (issue 834). Rather than pin a list of gates that the next new gate would miss, this walks the
 * built Payload config and asks every access function (collection, field, global, job) and every
 * endpoint the same question twice: once signed out, once as a student who otherwise looks like a
 * Site Administrator (same id as a staff account, `siteAdmin` role, a Subject Admin grant). The answers
 * must be the same.
 *
 * DB-free: `req.payload` throws on any use, so a gate that reaches the database does so on both sides
 * and the two outcomes still compare. The point is the branch taken on `req.user`, which happens first.
 */
import { describe, expect, it } from 'vitest'
import type { Endpoint, SanitizedConfig } from 'payload'

/**
 * Generated surfaces no request can reach. Each needs its reason; nothing else is skipped (Payload's
 * per-login `payload-preferences` included: `access/generatedSurfaces.ts` gates it).
 */
const EXEMPT_COLLECTIONS: Record<string, string> = {
  // `endpoints: false` and `graphQL: false` in Payload's own config: no API reaches it.
  'payload-migrations': 'no REST or GraphQL route exists',
}

/**
 * Field gates that differ only where the collection gate already refuses the student, so the field is
 * never evaluated for one. Each needs its reason; the collection gate itself is checked above.
 */
const EXEMPT_FIELDS: Record<string, string> = {
  // Payload's own base field (`auth/baseFields/sessions.js`): `user?.id === doc?.id`, no collection
  // check. Unreachable: `users` read (usersCollectionRead) refuses a non-staff login first.
  'users.sessions field read': 'Payload base field behind the users read gate',
}

/**
 * Endpoints whose issue asks a non-staff login to be refused with 403 rather than answered as signed
 * out (401). Still refused before anything is read or written: the sweep checks exactly these two
 * answers. Each needs its reason.
 */
const FORBIDDEN_NOT_SIGNED_OUT: Record<string, string> = {
  // Issue 877's acceptance: "401 signed out, 403 for a non-staff user".
  'post lesson-bundle-versions/:id/lesson-opened': 'issue 877: the lesson beacon answers 403',
  // Issue 1120's acceptance: "signed-in staff user who may read the plan; 401/403/404 otherwise".
  'post /lesson-plan-presentations/:id/downloaded': 'issue 1120: the download report answers 403',
}

const STAFF_ID = 7

/** A student login carrying every staff authority there is, so any `req.user as User` would grant. */
const student = {
  id: STAFF_ID,
  collection: 'students',
  email: 'student@example.com',
  roles: ['siteAdmin'],
  assignments: [{ role: 'subjectAdmin', subjectGrade: 1 }],
  _verified: true,
  _sid: 'student-session',
}

class StubPayloadUsed extends Error {}

/** Only the config is real (Payload's default `unlock` reads `admin.user` from it). */
let stubPayload: unknown

const makeReq = (user: unknown) =>
  ({
    user,
    payload: stubPayload,
    headers: new Headers(),
    context: {},
    routeParams: { id: String(STAFF_ID), filename: 'file.pdf' },
    query: {},
    searchParams: new URLSearchParams(),
    url: 'http://localhost/api/check',
    pathname: '/api/check',
    payloadAPI: 'REST',
    method: 'GET',
    t: (key: string) => key,
    i18n: { t: (key: string) => key },
    json: async () => ({}),
    formData: async () => new FormData(),
  }) as never

type Outcome = { result?: unknown; status?: unknown; threw?: string }

async function outcomeOf(run: () => unknown): Promise<Outcome> {
  try {
    const result = await run()
    if (result instanceof Response) return { status: result.status }
    return { result }
  } catch (error) {
    const e = error as { status?: unknown; message?: unknown; constructor?: { name?: string } }
    return { threw: `${e?.constructor?.name}:${String(e?.status)}:${String(e?.message)}` }
  }
}

type AnyFn = (args: unknown) => unknown

/** Ask one gate both ways; record a difference. */
async function compare(
  label: string,
  fn: AnyFn,
  args: (req: unknown) => Record<string, unknown>,
  diffs: string[],
): Promise<void> {
  const signedOut = await outcomeOf(() => fn(args(makeReq(null))))
  const asStudent = await outcomeOf(() => fn(args(makeReq(student))))
  if (JSON.stringify(signedOut) !== JSON.stringify(asStudent)) {
    diffs.push(
      `${label}: signed out ${JSON.stringify(signedOut)}, student ${JSON.stringify(asStudent)}`,
    )
  }
}

type LooseField = {
  name?: string
  access?: Record<string, AnyFn | undefined>
  fields?: LooseField[]
  tabs?: LooseField[]
  blocks?: LooseField[]
}

function* fieldAccess(fields: LooseField[] | undefined, path: string): Generator<[string, AnyFn]> {
  for (const field of fields ?? []) {
    const here = field.name ? `${path}.${field.name}` : path
    for (const [op, fn] of Object.entries(field.access ?? {})) {
      if (typeof fn === 'function') yield [`${here} field ${op}`, fn]
    }
    yield* fieldAccess(field.fields, here)
    yield* fieldAccess(field.tabs, here)
    for (const block of field.blocks ?? []) yield* fieldAccess(block.fields, here)
  }
}

const builtConfig = async (): Promise<SanitizedConfig> => {
  const config = await (await import('../../src/payload.config')).default
  stubPayload = new Proxy(
    { config },
    {
      get(target, prop) {
        if (prop === 'then') return undefined
        if (prop === 'config') return target.config
        throw new StubPayloadUsed(`payload.${String(prop)}`)
      },
    },
  )
  return config
}

describe('a non-staff login gets the signed-out answer', () => {
  it('from every access function', { timeout: 60_000 }, async () => {
    const config = await builtConfig()
    const diffs: string[] = []
    const withId = (req: unknown) => ({ req, id: STAFF_ID })
    const fieldArgs = (req: unknown) => ({
      req,
      id: STAFF_ID,
      data: {},
      doc: { id: STAFF_ID },
      siblingData: {},
    })

    let checked = 0
    for (const collection of config.collections) {
      if (Object.hasOwn(EXEMPT_COLLECTIONS, collection.slug)) continue
      for (const [op, fn] of Object.entries(collection.access ?? {})) {
        if (typeof fn !== 'function') continue
        await compare(`${collection.slug} ${op}`, fn as AnyFn, withId, diffs)
        checked++
      }
      for (const [label, fn] of fieldAccess(collection.fields as LooseField[], collection.slug)) {
        if (Object.hasOwn(EXEMPT_FIELDS, label)) continue
        await compare(label, fn, fieldArgs, diffs)
        checked++
      }
    }
    for (const global of config.globals) {
      for (const [op, fn] of Object.entries(global.access ?? {})) {
        if (typeof fn !== 'function') continue
        await compare(`global ${global.slug} ${op}`, fn as AnyFn, withId, diffs)
        checked++
      }
      for (const [label, fn] of fieldAccess(global.fields as LooseField[], global.slug)) {
        await compare(label, fn, fieldArgs, diffs)
        checked++
      }
    }
    for (const [op, fn] of Object.entries(config.jobs?.access ?? {})) {
      if (typeof fn !== 'function') continue
      await compare(`jobs ${op}`, fn as AnyFn, withId, diffs)
      checked++
    }

    expect(diffs, 'These gates let a non-staff login through; use staffUser/isStaffUser').toEqual(
      [],
    )
    // Guard against a walker that silently found nothing to check.
    expect(checked).toBeGreaterThan(100)
  })

  it('from every endpoint', { timeout: 60_000 }, async () => {
    const config = await builtConfig()
    const diffs: string[] = []
    const endpoints: [string, Endpoint][] = []
    for (const endpoint of config.endpoints ?? []) endpoints.push([endpoint.path, endpoint])
    for (const owner of [...config.collections, ...config.globals]) {
      if (Object.hasOwn(EXEMPT_COLLECTIONS, owner.slug)) continue
      for (const endpoint of owner.endpoints || []) {
        endpoints.push([`${owner.slug}${endpoint.path}`, endpoint])
      }
    }

    const forbidden: string[] = []
    for (const [path, endpoint] of endpoints) {
      const label = `${endpoint.method} ${path}`
      if (Object.hasOwn(FORBIDDEN_NOT_SIGNED_OUT, label)) {
        const run = (user: unknown) => outcomeOf(() => endpoint.handler(makeReq(user)))
        expect(await run(null), label).toEqual({ threw: 'APIError:401:Unauthorized' })
        expect(await run(student), label).toEqual({ threw: 'APIError:403:Forbidden' })
        forbidden.push(label)
        continue
      }
      await compare(
        `${endpoint.method} ${path}`,
        (req) => endpoint.handler(req as never),
        (req) => req as Record<string, unknown>,
        diffs,
      )
    }

    expect(diffs, 'These endpoints let a non-staff login through; use isStaffUser').toEqual([])
    // No stale exception: each one names an endpoint that exists.
    expect(forbidden.sort()).toEqual(Object.keys(FORBIDDEN_NOT_SIGNED_OUT).sort())
    expect(endpoints.length).toBeGreaterThan(50)
  })
})
