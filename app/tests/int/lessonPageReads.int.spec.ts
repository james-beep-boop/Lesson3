/**
 * The lesson page's database reads (issue 1015): it reads the selected version once, looks each name
 * up for its own account, and runs the same number of SQL queries whether the plan has one version or
 * ten, so a new per-version loop shows up here.
 *
 * The real page component runs against the test database with `QUERY_COUNT=1` (`lib/queryCount.ts`).
 * Only what needs a real HTTP request is stubbed: the session (who is signed in), this server's own
 * address (an Offline school's link labels) and the fire-and-forget usage count, whose queries would
 * otherwise land in the count at a random moment.
 *
 * ⚑ Rendering writes the lesson's HTML to the artifact cache, keyed by version id only. The spec gets
 * its own cache folder, removed afterwards, so a fixture lesson can never be served for a version
 * with the same id in another (development) database that shares the checkout's `.artifact-cache`.
 */
import { randomUUID } from 'node:crypto'
import { readdirSync, rmSync } from 'node:fs'
import { isValidElement, type ReactElement } from 'react'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const { session, cacheDir } = await vi.hoisted(async () => {
  // Before Payload starts: the Postgres adapter takes its query-counting logger at config load.
  process.env.QUERY_COUNT = '1'
  // Before the page loads: the artifact cache reads its folder once, at import.
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const cacheDir = mkdtempSync(join(tmpdir(), 'lesson-page-reads-'))
  process.env.ARTIFACT_CACHE_DIR = cacheDir
  return { session: { current: null as { payload: unknown; user: unknown } | null }, cacheDir }
})
vi.mock('../../src/lib/session', () => ({
  requireUserOrNotFound: async () => session.current,
}))
vi.mock('../../src/lib/thisServer', () => ({ thisServerAddresses: async () => [] }))
vi.mock('../../src/lib/usageCounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/usageCounts')>()),
  countUsage: vi.fn(),
}))

import LessonView from '../../src/app/(frontend)/lessons/[id]/page'
import LessonDetails from '../../src/components/LessonDetails'
import OfficialUpdateNotice from '../../src/components/OfficialUpdateNotice'
import { OFFICIAL_UPLOAD_CONTEXT } from '../../src/fields/officialChange'
import { RELEASE_FINGERPRINT_CONTEXT } from '../../src/fields/identity'
import { countQueries } from '../../src/lib/queryCount'
import type { LessonBundleVersion, LessonPlan } from '../../src/payload-types'
import {
  MARK,
  createVersionFixture,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'

const ROLES: RoleKey[] = ['teacher', 'editor', 'subjectAdmin', 'siteAdmin']

let fx: RoleFixture
let payload: Payload

beforeAll(async () => {
  fx = await setupRoleFixture()
  payload = fx.payload
}, 120_000)

afterAll(async () => {
  try {
    await fx?.teardown()
  } finally {
    rmSync(cacheDir, { recursive: true, force: true })
  }
})

/** The page as `role` gets it: the server-rendered element tree, client components not run. */
async function openLesson(role: RoleKey, planId: number, search: Record<string, string> = {}) {
  session.current = { payload, user: { ...fx.users[role], collection: 'users' } }
  return LessonView({
    params: Promise.resolve({ id: String(planId) }),
    searchParams: Promise.resolve(search),
  })
}

/** The props of every element of `type` in the tree (server components are not called). */
function propsOf(node: unknown, type: unknown): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = []
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit)
    if (!isValidElement(value)) return
    const props = (value as ReactElement<Record<string, unknown>>).props
    if (value.type === type) found.push(props)
    Object.values(props).forEach(visit)
  }
  visit(node)
  return found
}

/** Who the page says saved the version, and who it says uploaded the Official. */
async function namesOn(role: RoleKey, planId: number, search: Record<string, string> = {}) {
  const page = await openLesson(role, planId, search)
  const [details] = propsOf(page, LessonDetails)
  const [notice] = propsOf(page, OfficialUpdateNotice)
  const fields = details?.fields as { savedBy?: string } | null | undefined
  return {
    savedBy: fields?.savedBy ?? null,
    uploaderName: notice ? (notice.uploaderName as string | null) : undefined,
  }
}

/** Caller-access reads of one version during `run` (the page's own reads, not the render cache's). */
async function versionReads(versionId: number, run: () => Promise<unknown>) {
  const spy = vi.spyOn(payload, 'findByID')
  try {
    await run()
    return spy.mock.calls.filter(
      ([args]) =>
        args.collection === 'lesson-bundle-versions' &&
        args.id === versionId &&
        args.overrideAccess === false,
    ).length
  } finally {
    spy.mockRestore()
  }
}

describe('the lesson page reads', () => {
  it('the selected version once, for every user type', async () => {
    for (const role of ROLES) {
      expect(await versionReads(fx.version.id, () => openLesson(role, fx.plan.id)), role).toBe(1)
    }
  })

  it('the same number of SQL queries with one version and with ten', async () => {
    /** One page's queries, after a first open fills the per-version caches (the rendered HTML). */
    const queriesFor = async (role: RoleKey) => {
      await openLesson(role, fx.plan.id)
      const { queries } = await countQueries(() => openLesson(role, fx.plan.id))
      return queries
    }
    const one: Record<string, number> = {}
    for (const role of ROLES) one[role] = await queriesFor(role)

    // Nine more saved versions, by different people (each name would be one more read if the page
    // looked up every version's author).
    const authors = [fx.users.editor.id, fx.users.subjectAdmin.id, fx.users.siteAdmin.id, undefined]
    for (let i = 1; i <= 9; i++) {
      await createVersionFixture(payload, {
        planId: fx.plan.id,
        subjectGradeId: fx.subjectGrade.id,
        semver: `1.0.${i}`,
        authorId: authors[i % authors.length],
      })
    }
    const ten: Record<string, number> = {}
    for (const role of ROLES) ten[role] = await queriesFor(role)

    console.info('lesson page SQL queries (issue 1015)', { oneVersion: one, tenVersions: ten })
    for (const role of ROLES) expect(one[role], role).toBeGreaterThan(0)
    expect(ten).toEqual(one)
  }, 120_000)
})

describe('author and uploader names on the lesson page', () => {
  let plan: LessonPlan
  let release: LessonBundleVersion
  let saved: LessonBundleVersion
  const name = (role: RoleKey) => fx.users[role].name

  async function uploadRelease(semver: string, authorId: number) {
    const version = (await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...minimalBundleContent(),
        lessonPlan: plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver,
        title: `${MARK}Names ${semver}`,
        author: authorId,
      } as never,
      overrideAccess: true,
      context: { [RELEASE_FINGERPRINT_CONTEXT]: `${MARK}${randomUUID()}` },
    })) as LessonBundleVersion
    plan = await payload.update({
      collection: 'lesson-plans',
      id: plan.id,
      data: { officialVersion: version.id },
      overrideAccess: true,
      context: { [OFFICIAL_UPLOAD_CONTEXT]: fx.users.siteAdmin.id },
    })
    return version
  }

  beforeAll(async () => {
    const subjectGradeId = fx.subjectGrade.id
    plan = await payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Names plan`, subjectGrade: subjectGradeId },
      overrideAccess: true,
    })
    const first = await createVersionFixture(payload, {
      planId: plan.id,
      subjectGradeId,
      semver: '1.0.0',
    })
    await payload.update({
      collection: 'lesson-plans',
      id: plan.id,
      data: { officialVersion: first.id },
      overrideAccess: true,
    })
    // The Site Administrator uploads the Subject Administrator's ARES release.
    release = await uploadRelease('2.0.0', fx.users.subjectAdmin.id)
    saved = await createVersionFixture(payload, {
      planId: plan.id,
      subjectGradeId,
      semver: '2.0.1',
      authorId: fx.users.editor.id,
    })
  }, 60_000)

  it('the fixture is a recent upload by someone other than the author', () => {
    expect(plan.officialChangeSource).toBe('upload')
    expect(plan.officialChangedBy).toBeTruthy()
    expect(release.releaseFingerprint).toBeTruthy()
  })

  it.each([
    { viewer: 'editor', label: 'a Teacher with editing access' },
    { viewer: 'subjectAdmin', label: 'a Subject Administrator' },
    { viewer: 'siteAdmin', label: 'a Site Administrator' },
  ] as const)('shows the uploader only on the Official version, for $label', async ({ viewer }) => {
    expect(await namesOn(viewer, plan.id)).toEqual({
      savedBy: name('subjectAdmin'),
      uploaderName: name('siteAdmin'),
    })
    expect(await namesOn(viewer, plan.id, { version: String(saved.id) })).toEqual({
      savedBy: name('editor'),
      uploaderName: undefined,
    })
    expect(
      await versionReads(saved.id, () =>
        openLesson(viewer, plan.id, { version: String(saved.id) }),
      ),
    ).toBe(1)
  })

  it('a Teacher sees neither name', async () => {
    expect(await namesOn('teacher', plan.id)).toEqual({ savedBy: null, uploaderName: undefined })
  })

  it('reads each person’s name once, and one name once when the uploader is also the author', async () => {
    const spy = vi.spyOn(payload, 'findByID')
    try {
      const userIds = () =>
        spy.mock.calls.filter(([args]) => args.collection === 'users').map(([args]) => args.id)
      await namesOn('editor', plan.id)
      expect(userIds().sort()).toEqual([fx.users.subjectAdmin.id, fx.users.siteAdmin.id].sort())
      spy.mockClear()
      await namesOn('editor', plan.id, { version: String(saved.id) })
      expect(userIds()).toEqual([fx.users.editor.id])
    } finally {
      spy.mockRestore()
    }
    // Same person in both roles: the Site Administrator uploads their own ARES release.
    const own = await uploadRelease('3.0.0', fx.users.siteAdmin.id)
    const spyOwn = vi.spyOn(payload, 'findByID')
    try {
      expect(await namesOn('siteAdmin', plan.id, { version: String(own.id) })).toEqual({
        savedBy: name('siteAdmin'),
        uploaderName: name('siteAdmin'),
      })
      const users = spyOwn.mock.calls.filter(([args]) => args.collection === 'users')
      expect(users.map(([args]) => args.id)).toEqual([fx.users.siteAdmin.id])
    } finally {
      spyOwn.mockRestore()
    }
  })
})

describe('the spec’s own artifact cache', () => {
  it('holds the lessons it rendered, so none went to a shared cache folder', () => {
    expect(process.env.ARTIFACT_CACHE_DIR).toBe(cacheDir)
    expect(readdirSync(cacheDir, { recursive: true }).length).toBeGreaterThan(0)
  })
})
