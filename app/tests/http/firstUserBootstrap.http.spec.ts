/**
 * Fresh-install bootstrap over the real production HTTP surface.
 *
 * This file requires the disposable HTTP-test database to be empty when it starts. Every HTTP spec
 * owns and removes its users; failing that precondition is intentional because a leaked fixture
 * would make this exercise Payload's already-initialized refusal instead of the bootstrap path.
 */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getPayload, type Payload } from 'payload'

import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { rawToBundle } from '../../src/ingest/toBundle.js'
import config from '../../src/payload.config.js'
import { readInstallationId } from '../../src/lib/identity/installationId.js'
import type { SystemSetting } from '../../src/payload-types.js'
import { clearRateLimitBuckets } from '../helpers/db.js'
import {
  deleteUserFixture,
  MARK,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures.js'
import { login, url } from '../helpers/httpWire.js'
import { withAresIds } from '../helpers/pilotV2Fixture.js'

const publicApp = 'http://public-empty:3000'
const publicOrigin = 'https://public-empty.example.test'

const postJson = (path: string, body: unknown) =>
  fetch(url(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

/** Both stock bootstrap entry points must funnel to the one supported form (SPEC §8). */
const expectRedirectToLogin = async (path: string) => {
  const res = await fetch(url(path), { redirect: 'manual' })
  expect([307, 308]).toContain(res.status)
  const location = res.headers.get('location')
  expect(location, `${path} must redirect`).toBeTruthy()
  expect(new URL(location!, url('/')).pathname).toBe('/login')
}

const RUN = `first-bootstrap-${Date.now()}`
const candidates = [
  { email: `${RUN}-a@lesson3.local`, password: `pw-a-${RUN}-Strong!` },
  { email: `${RUN}-b@lesson3.local`, password: `pw-b-${RUN}-Strong!` },
] as const
const details = (index: number) => ({
  ...candidates[index]!,
  schoolName: `Kisumu School ${index + 1}`,
  aresSchoolCode: index === 0 ? ' ares-s0035 ' : 'ares-s000036',
  name: `Offline Site Administrator ${index + 1}`,
  passwordAgain: candidates[index]!.password,
  // Offline or Online school (issue 897): the two candidates choose differently, so the saved
  // value proves which submission won.
  onlineSchool: index === 1,
  // The address the setup page was opened at (issue 979): a loopback one is not stored.
  schoolAddress: index === 0 ? 'http://localhost:3000' : 'HTTP://ARES.local:3001/',
})

let payload: Payload
let original: SystemSetting
const userIds: Array<number | string> = []

beforeAll(async () => {
  payload = await getPayload({ config })
  const { totalDocs } = await payload.count({ collection: 'users', overrideAccess: true })
  expect(totalDocs, 'first-user bootstrap requires a created-empty HTTP test database').toBe(0)
  original = await payload.findGlobal({ slug: 'system-settings', overrideAccess: true })
}, 60_000)

afterAll(async () => {
  try {
    for (const id of userIds.reverse()) await deleteUserFixture(payload, id)
    if (userIds.length > 0) {
      const { schoolName, schoolAddress, aresSchoolCode, setupBy, setupAt, features } = original
      await payload.updateGlobal({
        slug: 'system-settings',
        data: { schoolName, schoolAddress, aresSchoolCode, setupBy, setupAt, features },
        overrideAccess: true,
      })
    }
  } finally {
    await clearRateLimitBuckets(payload, `%${RUN}%`)
  }
})

describe('public startup with an empty database', () => {
  it.each(['/login', '/', '/manage', '/guide'])('serves a plain 503 at %s', async (path) => {
    const response = await fetch(`${publicApp}${path}`, { redirect: 'manual' })
    expect(response.status).toBe(503)
    expect(response.headers.get('content-type')).toMatch(/^text\/html\b/)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const html = await response.text()
    expect(html).toContain("<h1>This site isn't ready yet</h1>")
    expect(html).toContain('docker compose logs app')
    expect(html).toContain('Going public')
    expect(html).not.toMatch(
      /<form\b|first-register|refusing to boot|SERVER_URL|ALLOW_FIRST_USER_BOOTSTRAP|Error:|public-empty\.example\.test/i,
    )
  })

  it('still refuses first-register after the page requests', async () => {
    const response = await fetch(`${publicApp}/api/users/first-register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: publicOrigin },
      body: JSON.stringify(details(0)),
    })
    const registration = (await response.json()) as { user?: { id: number } }
    if (registration.user) await deleteUserFixture(payload, registration.user.id)
    expect(response.status).toBe(500)
    expect(registration).toEqual({ message: 'There was an error initializing Payload' })
    await expect(
      payload.count({ collection: 'users', overrideAccess: true }),
    ).resolves.toMatchObject({ totalDocs: 0 })
  })
})

describe('offline first-user bootstrap', () => {
  it('renders setup at /login and keeps ordinary signup out of the empty-database path', async () => {
    const loginPage = await fetch(url('/login'))
    expect(loginPage.status).toBe(200)
    const html = await loginPage.text()
    expect(html).toContain('Set up this school')
    expect(html).toContain('ARES school code')
    expect(html).not.toContain('Forgot password?')

    await expectRedirectToLogin('/admin/create-first-user')
    await expectRedirectToLogin('/signup')

    const ordinaryCreate = await postJson('/api/users', {
      name: 'Wrong path',
      email: `${RUN}-wrong@lesson3.local`,
      password: candidates[0].password,
    })
    expect(ordinaryCreate.status).toBe(403)
    const nonJson = await fetch(url('/api/users/first-register'), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(details(0)),
    })
    expect(nonJson.status).toBe(400)
    expect(nonJson.headers.get('set-cookie')).toBeNull()
    await expect(
      payload.count({ collection: 'users', overrideAccess: true }),
    ).resolves.toMatchObject({
      totalDocs: 0,
    })
  })

  it.each([
    { aresSchoolCode: 'ARES-0035' },
    { aresSchoolCode: 'S0035' },
    { aresSchoolCode: '' },
    { schoolName: undefined },
    { schoolName: '   ' },
    { name: undefined },
    { passwordAgain: 'A different password' },
    { onlineSchool: undefined },
    { onlineSchool: 'online' },
    { onlineSchool: 1 },
    { schoolAddress: 'http://x/path' },
    { schoolAddress: 'javascript:alert(1)' },
    { email: 'name@school' },
  ])('rejects invalid setup details (%j)', async (invalid) => {
    const response = await postJson('/api/users/first-register', { ...details(0), ...invalid })
    expect(response.status).toBe(400)
    expect(response.headers.get('set-cookie')).toBeNull()
    await expect(payload.count({ collection: 'users' })).resolves.toMatchObject({ totalDocs: 0 })
    await expect(payload.findGlobal({ slug: 'system-settings' })).resolves.toMatchObject({
      schoolName: original.schoolName,
      aresSchoolCode: original.aresSchoolCode,
      setupBy: original.setupBy,
      setupAt: original.setupAt,
      features: { onlineSchool: original.features?.onlineSchool ?? false },
      schoolAddress: original.schoolAddress ?? null,
    })
  })

  it('answers an email without an ending with a sentence the page shows (Mark, v1.26)', async () => {
    const response = await postJson('/api/users/first-register', {
      ...details(0),
      email: 'name@school',
    })
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      errors: [{ message: 'Write a full email address, such as name@school.org.' }],
    })
  })

  /**
   * The fumbled-setup case, over the wire, because it is the one a technician actually meets.
   *
   * The signup budget is three per address per day. Payload's native `first-register` operation
   * creates with `overrideAccess: true`, so the limiter now classifies it as trusted without knowing
   * this route. Four failing attempts on ONE address must all be refused on their merits and none of
   * them throttled.
   *
   * ⚑ Its own address, not a `candidates` one: if this regresses, it must fail HERE rather than by
   * poisoning the race test's budget two tests later.
   */
  it('does not spend the signup budget while the installation is still empty', async () => {
    const fumbled = `${RUN}-fumble@lesson3.local`
    const attempts = []
    for (let attempt = 0; attempt < 4; attempt++) {
      attempts.push(
        // No password: rejected on its merits, so the users table stays empty and the NEXT
        // attempt is still a genuine bootstrap request.
        await postJson('/api/users/first-register', {
          ...details(0),
          email: fumbled,
          password: undefined,
        }),
      )
    }

    expect(attempts.map(({ status }) => status)).toEqual([400, 400, 400, 400])
    await expect(
      payload.count({ collection: 'users', overrideAccess: true }),
    ).resolves.toMatchObject({
      totalDocs: 0,
    })
  })

  it('creates exactly one verified administrator under a concurrent first-register race', async () => {
    const installationId = await readInstallationId(payload)
    const responses = await Promise.all(
      candidates.map((_, index) => postJson('/api/users/first-register', details(index))),
    )
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 403])

    // Only the winner has a body worth reading — the loser is refused and creates nothing to clean
    // up, so there is no second id to collect.
    const winnerIndex = responses.findIndex(({ status }) => status === 200)
    const winner = candidates[winnerIndex]!
    const response = responses[winnerIndex]!
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!
    expect(cookie).toBeTruthy()

    const body = (await response.json()) as { token?: string; user?: { id?: number | string } }
    expect(body.token).toBeTruthy()
    expect(body.user?.id).toBeDefined()
    userIds.push(body.user!.id!)

    const stored = await payload.findByID({
      collection: 'users',
      id: body.user!.id!,
      overrideAccess: true,
      showHiddenFields: true,
    })
    expect(stored.roles).toContain('siteAdmin')
    expect(stored._verified).toBe(true)
    await expect(payload.count({ collection: 'users' })).resolves.toMatchObject({ totalDocs: 1 })
    const settings = await payload.findGlobal({ slug: 'system-settings' })
    expect(settings).toMatchObject({
      schoolName: details(winnerIndex).schoolName,
      aresSchoolCode: winnerIndex === 0 ? 'ARES-S0035' : 'ARES-S000036',
      setupBy: stored.id,
      installationId,
      // Saved in the same transaction as the name, code and administrator (issue 897).
      features: { onlineSchool: winnerIndex === 1 },
      // Issue 979: the loopback address is dropped; the other is stored normalised.
      schoolAddress: winnerIndex === 1 ? 'http://ares.local:3001' : null,
    })
    expect(settings.setupAt).toBeTruthy()
    const session = await fetch(url('/api/users/me'), { headers: { Cookie: cookie } })
    expect(session.status).toBe(200)
    await expect(session.json()).resolves.toMatchObject({ user: { id: stored.id } })

    // The helper asserts a token came back, not merely a 200 — the failure mode `httpWire.ts` exists
    // to stop this suite re-introducing.
    await expect(login(winner.email, winner.password)).resolves.toBeTruthy()
  })

  it('closes the one-shot endpoint and restores the ordinary login screen', async () => {
    const second = await postJson('/api/users/first-register', {
      name: 'Second',
      email: `${RUN}-second@lesson3.local`,
      password: candidates[0].password,
    })
    expect(second.status).toBe(403)

    for (const loginUrl of [url('/login'), `${publicApp}/login`]) {
      const loginPage = await fetch(loginUrl)
      expect(loginPage.status).toBe(200)
      const html = await loginPage.text()
      expect(html).toContain('Sign in')
      expect(html).toContain('Forgot password?')
      expect(html).not.toContain('Set up this school')
    }
  })
})

/**
 * A note for later from Classroom Navigator (issue 1294, contract docs/CLASSROOM-MANAGER-API.md §6a) to a
 * running app with an HTTPS `SERVER_URL`, where Payload drops the sign-in cookie of a call that does not
 * say where it comes from. The rest of the contract is in `classroomFeedbackNotes.http.spec.ts`.
 *
 * ⚑ HERE BECAUSE OF THE ORDER. `public-empty` must meet an empty database first (above), and only starts
 * once there is a user. Another file could run before this one and start it too early.
 */
describe('a note for later with an HTTPS SERVER_URL', () => {
  let fx: RoleFixture
  let token: string
  const raw = withAresIds(pilotBundle)

  beforeAll(async () => {
    fx = await setupRoleFixture()
    await setForumEnabled(payload, true)
    token = await login(fx.users.teacher.email, fx.password)
    const version = await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle({
          ...raw,
          META: { ...raw.META, titleDoc: `${MARK}Classroom plan` },
          FINAL_EXPLANATION: {},
          SUMMARY_TABLE: {},
        }),
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '2.0.0',
      } as never,
    })
    await payload.update({
      collection: 'lesson-plans',
      id: fx.plan.id,
      data: {
        aresUnitId: raw.META.unitId,
        aresLessons: raw.LESSONS.map(({ lessonId }) => ({ lessonId })),
        officialVersion: version.id,
      },
    })
  }, 120_000)
  afterAll(() => fx?.teardown())

  const note = () => ({
    noteId: randomUUID(),
    about: 'lesson',
    text: 'Too long for one lesson',
    writtenAt: new Date().toISOString(),
  })
  async function send(body: ReturnType<typeof note>, headers: Record<string, string> = {}) {
    const path = `/api/v1/classroom/lessons/${raw.LESSONS[0]!.lessonId}/feedback-notes`
    const res = await fetch(`${publicApp}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `payload-token=${token}`,
        ...headers,
      },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json() }
  }
  const stored = async ({ noteId }: { noteId: string }) =>
    (
      await payload.find({
        collection: 'feedback-notes',
        where: { clientNoteId: { equals: noteId } },
        depth: 0,
      })
    ).docs

  it('is saved from a call with only the sign-in cookie, and once', async () => {
    const body = note()
    const first = await send(body)
    expect(first, JSON.stringify(first.body)).toMatchObject({ status: 201 })
    const saved = await stored(body)
    expect(saved).toMatchObject([{ owner: fx.users.teacher.id, source: 'classroom-manager' }])
    expect(first.body).toEqual({ noteId: body.noteId, savedAt: saved[0]!.createdAt })
    expect(await send(body)).toEqual({ status: 200, body: first.body })
  })

  it('is refused from a browser on another port or website, and taken from this one', async () => {
    const elsewhere: Record<string, string>[] = [
      { Origin: `${publicOrigin}:9999` },
      { Origin: 'https://evil.example' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { Origin: `${publicOrigin}:9999`, 'Sec-Fetch-Site': 'same-site' },
    ]
    for (const headers of elsewhere) {
      const body = note()
      const { status } = await send(body, headers)
      // 401 when Payload has already dropped the cookie, 403 from the endpoint's own check.
      expect([401, 403], JSON.stringify(headers)).toContain(status)
      expect(await stored(body)).toEqual([])
    }
    expect((await send(note(), { Origin: publicOrigin })).status).toBe(201)
  })
})
