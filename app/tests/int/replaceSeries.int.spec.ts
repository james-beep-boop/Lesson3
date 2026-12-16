/**
 * Issue 770: replace a plan's or presentation's Official with a new 1.0.0 (`lib/replaceSeries.ts`),
 * keep the old imported versions out of sight, and leave everything a person made untouched.
 *
 * The plan scenario follows the issue: Official 2.0.0 (an ARES release, on 1.0.0), a teacher's 2.0.1,
 * a teacher's 2.0.2 that is a Combine result (2.0.1 combined with the Official), and a teacher's
 * draft on the Official. After the replace, saves, Combine and the draft run through the real
 * endpoints and helpers.
 */
import { sql } from '@payloadcms/db-postgres'
import {
  commitTransaction,
  createLocalReq,
  initTransaction,
  killTransaction,
  type PayloadRequest,
} from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import { DECK_IMPORT_CONTENT } from '../../src/decks/versionIdentity'
import { DeckVersions } from '../../src/collections/DeckVersions'
import { combinePreviewEndpoint } from '../../src/endpoints/combinePreview'
import { recentlyDeletedEndpoints } from '../../src/endpoints/recentlyDeleted'
import {
  exportVersionPrepareEndpoint,
  exportVersionStatusEndpoint,
} from '../../src/endpoints/exportVersion'
import { makeOfficialEndpoint, saveAsNewEndpoint } from '../../src/endpoints/versionEdit'
import { deleteExportArtifacts, versionScope } from '../../src/generator/exportArtifacts'
import {
  GENERATE_VERSION_ARTIFACT_SLUG,
  INTERACTIVE_EXPORT_QUEUE,
} from '../../src/jobs/generateVersionArtifact'
import { RELEASE_FINGERPRINT_CONTEXT } from '../../src/fields/identity'
import { PREWARM_AFTER_COMMIT } from '../../src/jobs/prewarmDeckArtifacts'
import { purgeReplacedItems } from '../../src/jobs/purgeDeletedItems'
import { listDeletedItems, storedDocs, type DeletedKind } from '../../src/lib/deletedItems'
import { findDraftCombineSuggestion } from '../../src/lib/editRecovery/draftCombineSuggestion'
import { start, type RecoveryToken } from '../../src/lib/editRecovery/kernel'
import { listUnsavedWork } from '../../src/lib/editRecovery/unsavedWork'
import { newerReleaseSuggestion } from '../../src/lib/aresReleasePresentation'
import { findReadableVersions, findReleaseHistory } from '../../src/lib/readBundle'
import { relId } from '../../src/lib/relId'
import { deleteReplaced, listReplacedItems } from '../../src/lib/replacedItems'
import { replaceSeries } from '../../src/lib/replaceSeries'
import { nextSemverForPlan } from '../../src/lib/semver'
import { deckSeries, planSeries, versionRoundNote } from '../../src/lib/versionSeries'
import type { DeckVersion, LessonBundleVersion, User } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import { setRecoveryContent } from '../helpers/editRecovery'
import {
  createUserVerified,
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { fieldErrors } from '../helpers/payloadErrors'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { stillPendingAfterWindow } from '../helpers/rowLocks'

let fx: RoleFixture

const caller = (role: RoleKey = 'siteAdmin') =>
  createLocalReq({ user: { ...fx.users[role], collection: 'users' } }, fx.payload)

const stored = async (collection: DeletedKind, id: number) =>
  (await storedDocs(await caller(), collection, { id: { equals: id } }))[0]

const planVersionById = (id: number) =>
  fx.payload.findByID({
    collection: 'lesson-bundle-versions',
    id,
    depth: 0,
    overrideAccess: true,
  }) as Promise<LessonBundleVersion>

type VersionSlug = 'lesson-bundle-versions' | 'deck-versions'

/**
 * Whether `role` can read this version by id with their own access (Payload's 404 otherwise).
 *
 * Plain, it is a Local API read like every server-rendered page makes (the lesson page, Manage).
 * With `page`, it is made as the admin page at that path makes it: Payload's `initReq` builds the
 * page's Local API request with the page path, and the document view reads the version with it
 * (`getDocumentData`). `editorPage` gives the editor view's own path for a version.
 */
async function readsById(
  role: RoleKey | User,
  collection: VersionSlug,
  id: number,
  { page }: { page?: string } = {},
) {
  const user = typeof role === 'string' ? fx.users[role] : role
  try {
    await fx.payload.findByID({
      collection,
      id,
      depth: 0,
      overrideAccess: false,
      user,
      ...(page
        ? {
            req: await createLocalReq(
              { user: { ...user, collection: 'users' }, urlSuffix: page },
              fx.payload,
            ),
          }
        : {}),
    })
    return true
  } catch (error) {
    expect((error as { status?: number }).status).toBe(404)
    return false
  }
}

const editorPage = (collection: VersionSlug, id: number) => `/admin/collections/${collection}/${id}`

async function listedIds(
  role: RoleKey | User,
  collection: 'lesson-bundle-versions' | 'deck-versions',
  where: object,
) {
  const { docs } = await fx.payload.find({
    collection,
    where: where as never,
    depth: 0,
    pagination: false,
    overrideAccess: false,
    user: typeof role === 'string' ? fx.users[role] : role,
  })
  return docs.map((doc) => doc.id)
}

/** The status a handler or write answers with: its response's, or the error's. */
const statusOf = (run: Promise<{ status: number }> | { status: number }) =>
  Promise.resolve(run).then(
    (response) => response.status,
    (error: { status?: number }) => error.status,
  )

/** The ordinary delete, with `role`'s own access, as the native route and the editor's button do. */
const nativeDelete = (
  role: RoleKey,
  collection: 'lesson-bundle-versions' | 'deck-versions',
  id: number,
) =>
  statusOf(
    fx.payload
      .delete({ collection, id, overrideAccess: false, user: fx.users[role] })
      .then(() => ({ status: 200 })),
  )

/** A Teacher with editing access in the fixture's subject-grade, made for one test. */
const makeEditor = (name: string) =>
  createUserVerified(fx.payload, {
    name: `${MARK}${name}`,
    email: `${MARK.toLowerCase()}${name}@example.com`,
    password: 'replace-series-test-1234',
    assignments: [{ subjectGrade: fx.subjectGrade.id, role: 'editor' }],
  } as never)

/** Start a draft on a version as `userId`, as clicking Edit does. */
async function startDraft(
  userId: number,
  collection: 'lesson-bundle-versions' | 'deck-versions',
  version: { id: number; updatedAt: string },
  lessonPlanId?: number,
): Promise<RecoveryToken> {
  const started = await start({ payload: fx.payload, transactionID: undefined } as never, {
    userId,
    sourceVersionId: version.id,
    collection,
    ...(lessonPlanId ? { lessonPlanId } : {}),
    sourceUpdatedAt: version.updatedAt,
    schemaVersion: 'sv-1',
  })
  if (!started.ok) throw new Error('could not start a draft')
  return started.token
}

/** One plan version written as the system paths write one. */
async function planVersion(
  planId: number,
  semver: string,
  {
    source,
    author,
    mergedFrom,
    fingerprint,
    reflection,
    purpose,
  }: {
    source?: number
    author?: number
    mergedFrom?: number
    fingerprint?: string
    reflection?: string
    purpose?: string
  } = {},
) {
  const content = minimalBundleContent()
  return (await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      meta: { ...content.meta, substrand_id: `99.7.${planId}` },
      lessons: content.lessons.map((lesson) => ({
        ...lesson,
        teacherReflection: reflection ?? lesson.teacherReflection,
        slo: { ...lesson.slo, purpose: purpose ?? lesson.slo.purpose },
      })),
      lessonPlan: planId,
      subjectGrade: fx.subjectGrade.id,
      semver,
      title: `${MARK}Replace plan ${semver}`,
      ...(source ? { sourceVersion: source } : {}),
      ...(author ? { author } : {}),
      ...(mergedFrom ? { mergedFrom } : {}),
    } as never,
    ...(fingerprint ? { context: { [RELEASE_FINGERPRINT_CONTEXT]: fingerprint } } : {}),
    overrideAccess: true,
  })) as LessonBundleVersion
}

/** Save through the real save-as-new endpoint, as `role`, changing the teacher reflection. */
async function saveFrom(
  role: RoleKey,
  sourceId: number,
  reflection: string,
  mergeParent?: number,
  { token, deleteSource }: { token?: RecoveryToken; deleteSource?: boolean } = {},
): Promise<LessonBundleVersion & { sourceDeleted?: boolean }> {
  const source = await planVersionById(sourceId)
  const req = await caller(role)
  const form = new FormData()
  form.set(
    'data',
    JSON.stringify({
      ...source,
      lessons: source.lessons!.map((lesson) => ({ ...lesson, teacherReflection: reflection })),
    }),
  )
  if (mergeParent) form.set('mergeParent', String(mergeParent))
  if (token) {
    form.set('recoveryGeneration', String(token.generation))
    form.set('recoveryExpectedRevision', String(token.revision))
  }
  req.formData = async () => form
  req.routeParams = { id: String(source.id) }
  req.query = deleteSource ? { deleteSource: 'true' } : {}
  const response = await saveAsNewEndpoint.handler(req)
  const body = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(200)
  return { ...(await planVersionById(body.id)), sourceDeleted: body.sourceDeleted }
}

async function inTransaction<T>(run: (req: PayloadRequest) => Promise<T>): Promise<T> {
  const req = await caller()
  expect(await initTransaction(req)).toBe(true)
  try {
    const result = await run(req)
    await commitTransaction(req)
    return result
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

/** The teacher reflection both the old Official and the new plan carry; teachers change it. */
const RELEASE_REFLECTION = 'The second release reflection.'

const fingerprint = (n: number) => `ares-content-v1:sha256:${MARK}${n}`.padEnd(80, '0')

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)
afterAll(async () => {
  await fx?.teardown()
})

describe('replace a lesson plan', () => {
  let planId: number
  let v100: LessonBundleVersion
  let v200: LessonBundleVersion
  let t201: LessonBundleVersion
  let t202: LessonBundleVersion
  let incoming: number
  /** The first save from the new Official (1.0.1), made by the numbering test. */
  let edited: LessonBundleVersion
  const before = new Map<number, unknown>()

  beforeAll(async () => {
    const plan = await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Replace plan`, subjectGrade: fx.subjectGrade.id },
      overrideAccess: true,
    })
    planId = plan.id
    v100 = await planVersion(planId, '1.0.0', { fingerprint: fingerprint(1) })
    v200 = await planVersion(planId, '2.0.0', {
      source: v100.id,
      fingerprint: fingerprint(2),
      purpose: 'The second release purpose.',
      reflection: RELEASE_REFLECTION,
    })
    await fx.payload.update({
      collection: 'lesson-plans',
      id: planId,
      data: { officialVersion: v200.id },
      overrideAccess: true,
    })
    t201 = await saveFrom('editor', v200.id, 'A teacher reflection.')
    // A Combine result: the teacher's 2.0.1 combined with the Official.
    t202 = await saveFrom('editor', t201.id, 'A combined teacher reflection.', v200.id)
    expect([t201.semver, t202.semver]).toEqual(['2.0.1', '2.0.2'])
    expect(relId(t202.mergedFrom)).toBe(v200.id)

    // The teacher's draft on the Official, holding unsaved work.
    const started = await start({ payload: fx.payload, transactionID: undefined } as never, {
      userId: fx.users.editor.id,
      sourceVersionId: v200.id,
      collection: 'lesson-bundle-versions',
      lessonPlanId: planId,
      sourceUpdatedAt: v200.updatedAt,
      schemaVersion: 'sv-1',
    })
    expect(started.ok).toBe(true)
    await setRecoveryContent(fx.payload, v200.id, fx.users.editor.id, {
      lessons: { L1: { overview: 'Unsaved draft text.' } },
    })

    for (const version of [t201, t202]) {
      before.set(version.id, await stored('lesson-bundle-versions', version.id))
    }

    const result = await inTransaction((req) =>
      replaceSeries(req, planSeries, planId, {
        data: {
          ...minimalBundleContent(),
          meta: { ...minimalBundleContent().meta, substrand_id: `99.7.${planId}` },
          lessons: minimalBundleContent().lessons.map((lesson) => ({
            ...lesson,
            teacherReflection: RELEASE_REFLECTION,
            slo: { ...lesson.slo, purpose: 'The rewritten plan purpose.' },
          })),
          title: `${MARK}Replace plan rewritten`,
        },
        context: { [RELEASE_FINGERPRINT_CONTEXT]: fingerprint(3) },
        parentData: { title: `${MARK}Replace plan rewritten` },
      }),
    )
    expect(result).toMatchObject({ round: 2, previousOfficial: v200.id })
    expect(result.replaced).toEqual([v100.id, v200.id].sort((a, b) => a - b))
    incoming = result.versionId
  }, 120_000)

  it('makes the new plan Official as 1.0.0 in round 2, based on the old Official', async () => {
    const plan = await fx.payload.findByID({ collection: 'lesson-plans', id: planId, depth: 0 })
    expect(plan.round).toBe(2)
    expect(relId(plan.officialVersion)).toBe(incoming)
    expect(plan.title).toBe(`${MARK}Replace plan rewritten`)
    const created = await planVersionById(incoming)
    expect(created).toMatchObject({ semver: '1.0.0', round: 2, replacedAt: null })
    expect(created.author ?? null).toBeNull()
    expect(created.releaseFingerprint).toBe(fingerprint(3))
    expect(relId(created.sourceVersion)).toBe(v200.id)
    expect(created.lineage).toEqual([v100.id, v200.id])
  })

  it('stamps only the imported versions of the older round as replaced', async () => {
    for (const version of [v100, v200]) {
      const row = await stored('lesson-bundle-versions', version.id)
      expect(row.replacedAt).toEqual(expect.any(String))
      expect(row.round).toBe(1)
      expect(row.semver).toBe(version.semver)
    }
  })

  it('leaves every version a person saved exactly as it was', async () => {
    for (const [id, snapshot] of before) {
      expect(await stored('lesson-bundle-versions', id)).toEqual(snapshot)
    }
  })

  it('hides replaced versions from everyone but Site administrators', async () => {
    const where = { lessonPlan: { equals: planId } }
    for (const role of ['teacher', 'subjectAdmin'] as const) {
      expect(await readsById(role, 'lesson-bundle-versions', v100.id)).toBe(false)
      expect(await readsById(role, 'lesson-bundle-versions', v200.id)).toBe(false)
      expect(await listedIds(role, 'lesson-bundle-versions', where)).toEqual(
        expect.not.arrayContaining([v100.id, v200.id]),
      )
    }
    expect(await listedIds('editor', 'lesson-bundle-versions', where)).toEqual(
      expect.not.arrayContaining([v100.id, v200.id]),
    )
    expect(await readsById('editor', 'lesson-bundle-versions', v100.id)).toBe(false)
    expect(await readsById('siteAdmin', 'lesson-bundle-versions', v200.id)).toBe(true)
    expect(await listedIds('siteAdmin', 'lesson-bundle-versions', where)).toEqual(
      expect.arrayContaining([v100.id, v200.id, t201.id, t202.id, incoming]),
    )
  })

  it('opens the draft whose base was replaced, for its owner only, and offers the new release', async () => {
    const plans = 'lesson-bundle-versions'
    // The editor view of that version opens it …
    expect(await readsById('editor', plans, v200.id, { page: editorPage(plans, v200.id) })).toBe(
      true,
    )
    // … and no other page does, though each is a Local API read like the editor view (review of
    // #795, R1): the lesson page, Manage, the editor view of another version, and the presentation
    // editor at the same number.
    for (const page of [
      undefined,
      `/lessons/${planId}`,
      '/manage',
      editorPage(plans, t202.id),
      `${editorPage(plans, v200.id)}/api`,
      editorPage('deck-versions', v200.id),
    ]) {
      expect(await readsById('editor', plans, v200.id, { page }), String(page)).toBe(false)
    }
    const drafts = await listUnsavedWork(await caller('editor'), fx.users.editor)
    expect(drafts.map((row) => row.versionId)).toContain(v200.id)
    expect(await findDraftCombineSuggestion(fx.payload, v200, fx.users.editor)).toEqual({
      id: incoming,
      semver: '1.0.0',
      kind: 'release',
    })
    // A draft on the teacher's own older version is offered the same new release.
    expect(await findDraftCombineSuggestion(fx.payload, t202, fx.users.editor)).toEqual({
      id: incoming,
      semver: '1.0.0',
      kind: 'release',
    })
  })

  it('combines the teacher’s 2.0.2 with the new 1.0.0 three-way, through the replaced Official', async () => {
    const req = await caller('editor')
    req.routeParams = { id: String(t202.id) }
    req.query = { with: String(incoming) }
    const response = await combinePreviewEndpoint.handler(req)
    const body = await response.json()
    expect(response.status, JSON.stringify(body)).toBe(200)
    // The replaced Official is the merge's ancestor, but the teacher cannot read it: not named.
    expect(body.base).toBeNull()
    expect(body.plan).toMatchObject({ ok: true, ancestry: 'three-way', conflicts: [] })
    // Each side says which plan it is from, wherever the review names it (review of #795, R6).
    expect(body.a).toEqual({ id: t202.id, semver: '2.0.2', note: 'Based on an older plan' })
    expect(body.b).toEqual({ id: incoming, semver: '1.0.0', note: null })
  })

  it('offers the teacher’s saved changes on the new Official through the replaced release', async () => {
    // The lesson page's newer-release prompt, as it reads for the teacher with editing access.
    const versions = await findReadableVersions(
      fx.payload,
      { planId, user: fx.users.editor },
      { withAncestry: true },
    )
    const official = versions.find((v) => v.id === incoming)
    expect(versions.map((v) => v.id)).not.toContain(v200.id)
    // The readable list alone has lost the release the teacher's work is based on …
    expect(newerReleaseSuggestion(versions, official, fx.users.editor.id)).toBeNull()
    // … the release history keeps it, and the prompt names only the teacher's version and the Official.
    const history = await findReleaseHistory(fx.payload, planId)
    expect(history.map((v) => v.id)).toEqual(expect.arrayContaining([v100.id, v200.id, incoming]))
    expect(newerReleaseSuggestion(versions, official, fx.users.editor.id, history)).toEqual({
      ownId: t202.id,
      ownSemver: '2.0.2',
      officialId: incoming,
    })
  })

  it('opens a replaced base only for a draft holding work, while editing access lasts', async () => {
    const drafter = await makeEditor('drafter')
    // An Edit click with no typing is not work: no exception.
    await startDraft(drafter.id, 'lesson-bundle-versions', v100, planId)
    const v100Page = { page: editorPage('lesson-bundle-versions', v100.id) }
    const v200Page = { page: editorPage('lesson-bundle-versions', v200.id) }
    expect(await readsById(drafter, 'lesson-bundle-versions', v100.id, v100Page)).toBe(false)
    // Typed work opens it, by id only.
    await startDraft(drafter.id, 'lesson-bundle-versions', v200, planId)
    await setRecoveryContent(fx.payload, v200.id, drafter.id, {
      lessons: { L1: { overview: 'The drafter’s text.' } },
    })
    expect(await readsById(drafter, 'lesson-bundle-versions', v200.id, v200Page)).toBe(true)
    expect(await listedIds(drafter, 'lesson-bundle-versions', { id: { equals: v200.id } })).toEqual(
      [],
    )
    // Losing editing access closes it, though the draft is still there.
    const demoted = (await fx.payload.update({
      collection: 'users',
      id: drafter.id,
      data: { assignments: [] },
      overrideAccess: true,
    })) as User
    expect(await readsById(demoted, 'lesson-bundle-versions', v200.id, v200Page)).toBe(false)
  })

  it('refuses to make a replaced version Official again', async () => {
    // The message and path are asserted so a pass cannot come from another pointer guard.
    expect(
      await fieldErrors(
        fx.payload.update({
          collection: 'lesson-plans',
          id: planId,
          data: { officialVersion: v200.id },
          overrideAccess: false,
          user: fx.users.siteAdmin,
        }),
      ),
    ).toEqual([
      {
        message: expect.stringMatching(/replaced version cannot be made Official/),
        path: 'officialVersion',
      },
    ])
    const plan = await fx.payload.findByID({ collection: 'lesson-plans', id: planId, depth: 0 })
    expect(relId(plan.officialVersion)).toBe(incoming)
  })

  it('numbers each save within the round of the version it starts from', async () => {
    const fromNew = await saveFrom('editor', incoming, 'Edited the new plan.')
    expect(fromNew).toMatchObject({ semver: '1.0.1', round: 2 })
    edited = fromNew
    const plan = await fx.payload.findByID({ collection: 'lesson-plans', id: planId, depth: 0 })
    expect(versionRoundNote(planSeries, fromNew, plan.round)).toBeNull()

    const fromOld = await saveFrom('editor', t202.id, 'Edited the older plan.')
    expect(fromOld).toMatchObject({ semver: '2.0.3', round: 1 })
    expect(versionRoundNote(planSeries, fromOld, plan.round)).toBe('Based on an older plan')

    // A Combine result goes into the newer of its two rounds.
    const combined = await saveFrom('editor', t202.id, 'Combined across rounds.', incoming)
    expect(combined).toMatchObject({ semver: '1.0.2', round: 2 })
    expect(await nextSemverForPlan(fx.payload, planId, undefined, planSeries, 1)).toBe('2.0.4')
    expect(await nextSemverForPlan(fx.payload, planId)).toBe('1.0.3')
  }, 60_000)

  it('keeps the replaced ancestor’s text out of a conflict the teacher must resolve', async () => {
    // Both sides changed the reflection since the replaced 2.0.0: the teacher's 2.0.2 and 1.0.1.
    const preview = async (role: RoleKey) => {
      const req = await caller(role)
      req.routeParams = { id: String(t202.id) }
      req.query = { with: String(edited.id) }
      const response = await combinePreviewEndpoint.handler(req)
      const body = await response.json()
      expect(response.status, JSON.stringify(body)).toBe(200)
      return body
    }
    const teacher = await preview('editor')
    expect(teacher.base).toBeNull()
    expect(teacher.plan).toMatchObject({ ok: true, ancestry: 'three-way' })
    expect(teacher.plan.conflicts.length).toBeGreaterThan(0)
    for (const conflict of teacher.plan.conflicts) expect(conflict.base).toBeNull()
    expect(JSON.stringify(teacher)).not.toContain(RELEASE_REFLECTION)
    expect(JSON.stringify(teacher)).not.toContain('2.0.0')

    // A Site administrator can read the replaced version, so they see it as before.
    const admin = await preview('siteAdmin')
    expect(admin.base).toEqual({ id: v200.id, semver: '2.0.0', note: 'Replaced' })
    expect(admin.plan.conflicts.map((c: { base: string | null }) => c.base)).toContain(
      RELEASE_REFLECTION,
    )
  })

  it('lets nobody delete a replaced version the ordinary way, not even with Save', async () => {
    for (const role of ['siteAdmin', 'subjectAdmin'] as const) {
      expect([403, 404]).toContain(await nativeDelete(role, 'lesson-bundle-versions', v200.id))
    }
    // Save from the replaced base, asking to delete it: the save happens, the source stays.
    const token = await startDraft(fx.users.siteAdmin.id, 'lesson-bundle-versions', v200, planId)
    const saved = await saveFrom('siteAdmin', v200.id, 'Saved over the old plan.', undefined, {
      token,
      deleteSource: true,
    })
    expect(saved).toMatchObject({ round: 1, sourceDeleted: false })
    expect(relId(saved.sourceVersion)).toBe(v200.id)
    expect(await stored('lesson-bundle-versions', v200.id)).toMatchObject({
      replacedAt: expect.any(String),
    })
  }, 60_000)

  it('lists the replaced versions for Manage and deletes them through Recently deleted', async () => {
    const items = await listReplacedItems(await caller())
    expect(
      items.filter((item) => item.kind === planSeries.versions).map((item) => item.id),
    ).toEqual(expect.arrayContaining([v100.id, v200.id]))
    const listed = items.find((item) => item.id === v100.id)!
    expect(listed).toMatchObject({
      version: '1.0.0',
      href: `/lessons/${planId}?version=${v100.id}`,
    })
    expect(listed.daysLeft).toBeGreaterThanOrEqual(364)

    // A version nobody replaced is never matched, even when asked for by id.
    expect(
      await inTransaction((req) =>
        deleteReplaced(req, planSeries.versions, { id: { equals: t201.id } }),
      ),
    ).toBe(0)
    expect(await stored('lesson-bundle-versions', t201.id)).toBeDefined()

    const snapshot = await stored('lesson-bundle-versions', v100.id)
    expect(
      await inTransaction((req) =>
        deleteReplaced(req, planSeries.versions, { id: { equals: v100.id } }),
      ),
    ).toBe(1)
    expect(await stored('lesson-bundle-versions', v100.id)).toBeUndefined()
    const held = (await listDeletedItems(await caller())).find(
      (item) =>
        item.kind === 'lesson-bundle-versions' &&
        item.version === '1.0.0' &&
        item.title === v100.title,
    )
    expect(held).toBeDefined()

    // Held, it is still the Site administrators' alone: a Subject-grade administrator, who could
    // restore an ordinary version of their grade, neither sees it nor restores it.
    expect((await listDeletedItems(await caller('subjectAdmin'))).map((i) => i.id)).not.toContain(
      held!.id,
    )
    const scoped = await caller('subjectAdmin')
    scoped.routeParams = { id: held!.id }
    expect(await statusOf(recentlyDeletedEndpoints[1].handler(scoped))).toBe(404)

    // Restored: still replaced, in its old round, so its 1.0.0 cannot clash with the new one.
    const req = await caller()
    req.routeParams = { id: held!.id }
    expect((await recentlyDeletedEndpoints[1].handler(req)).status).toBe(200)
    const restored = await stored('lesson-bundle-versions', v100.id)
    expect(restored).toMatchObject({ round: 1, semver: '1.0.0', replacedAt: snapshot.replacedAt })
    expect(await readsById('teacher', 'lesson-bundle-versions', v100.id)).toBe(false)
  }, 60_000)

  it('purges replaced versions older than the retention, through Recently deleted, and nothing else', async () => {
    const db = drizzleOf(fx.payload)
    const old = new Date(Date.now() - 400 * 86_400_000).toISOString()
    await db.execute(
      sql`UPDATE lesson_bundle_versions SET replaced_at = ${old} WHERE id = ${v100.id}`,
    )
    // A person's version, however old, is never replaced and so never purged.
    await db.execute(
      sql`UPDATE lesson_bundle_versions SET created_at = ${old}, updated_at = ${old} WHERE id = ${t201.id}`,
    )
    // As the nightly job runs it: no signed-in user.
    const removed = await purgeReplacedItems(await createLocalReq({}, fx.payload))
    expect(removed).toBeGreaterThanOrEqual(1)
    expect(await stored('lesson-bundle-versions', v100.id)).toBeUndefined()
    expect(await stored('lesson-bundle-versions', v200.id)).toMatchObject({
      replacedAt: expect.any(String),
    })
    expect(await stored('lesson-bundle-versions', t201.id)).toBeDefined()
    expect(await stored('lesson-bundle-versions', t202.id)).toBeDefined()
    const held = (await listDeletedItems(await caller())).find(
      (item) => item.kind === 'lesson-bundle-versions' && item.title === v100.title,
    )
    expect(held).toMatchObject({ version: '1.0.0', deletedBy: 'Automatic cleanup' })
  }, 60_000)
})

/**
 * Review of #795 (R2, R3, R4, R7): a replace that commits while another write is waiting for the
 * plan. Each test holds a real `replaceSeries` transaction open (it owns the plan's row lock, and its
 * stamps are not yet visible), starts the competing write, checks that the write is waiting, then
 * commits the replace and looks at what the waiting write did.
 */
describe('a replace that commits while another write waits', () => {
  let fingerprints = 100
  const nextFingerprint = () => fingerprint(++fingerprints)

  /** A plan with an imported Official 1.0.0, an imported candidate 2.0.0 and a teacher's 1.0.1. */
  async function racePlan(name: string) {
    const plan = await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Race ${name}`, subjectGrade: fx.subjectGrade.id },
      overrideAccess: true,
    })
    const official = await planVersion(plan.id, '1.0.0', { fingerprint: nextFingerprint() })
    await fx.payload.update({
      collection: 'lesson-plans',
      id: plan.id,
      data: { officialVersion: official.id },
      overrideAccess: true,
    })
    const candidate = await planVersion(plan.id, '2.0.0', {
      source: official.id,
      fingerprint: nextFingerprint(),
    })
    const teacher = await planVersion(plan.id, '1.0.1', {
      source: official.id,
      author: fx.users.editor.id,
    })
    return { planId: plan.id, official, candidate, teacher }
  }

  /** Run a replace in its own transaction and leave it open; `settle` commits it (once). */
  async function openReplace(planId: number) {
    const req = await caller()
    expect(await initTransaction(req)).toBe(true)
    let open = true
    try {
      const result = await replaceSeries(req, planSeries, planId, {
        data: {
          ...minimalBundleContent(),
          meta: { ...minimalBundleContent().meta, substrand_id: `99.7.${planId}` },
          title: `${MARK}Race replaced`,
        },
        context: { [RELEASE_FINGERPRINT_CONTEXT]: nextFingerprint() },
      })
      return {
        result,
        settle: async () => {
          if (!open) return
          open = false
          await commitTransaction(req)
        },
      }
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  }

  const planRow = (id: number) =>
    fx.payload.findByID({ collection: 'lesson-plans', id, depth: 0, overrideAccess: true })

  it('keeps the round a replace committed while a bulk update of the plan waited (R4)', async () => {
    const race = await racePlan('round')
    const replace = await openReplace(race.planId)
    try {
      // The bulk route: it reads the plan (round 1) before it waits for the row.
      const renaming = fx.payload.update({
        collection: 'lesson-plans',
        where: { id: { equals: race.planId } },
        data: { title: `${MARK}Race round renamed` },
        overrideAccess: true,
      })
      expect(await stillPendingAfterWindow(renaming), 'the bulk update waits').toBe(true)
      await replace.settle()
      expect((await renaming).errors, 'the bulk update').toEqual([])
    } finally {
      await replace.settle()
    }
    const plan = await planRow(race.planId)
    expect(plan, 'after the bulk update').toMatchObject({
      round: 2,
      title: `${MARK}Race round renamed`,
    })
    expect(relId(plan.officialVersion), 'Official after the bulk update').toBe(
      replace.result.versionId,
    )

    // A stale copy written back on purpose changes nothing either, on the plan or on a version.
    await fx.payload.update({
      collection: 'lesson-plans',
      id: race.planId,
      data: { round: 1 } as never,
      overrideAccess: true,
    })
    expect((await planRow(race.planId)).round, 'round written back on the plan').toBe(2)
    await fx.payload.update({
      collection: 'lesson-bundle-versions',
      id: race.official.id,
      data: { round: 7, replacedAt: null } as never,
      overrideAccess: true,
    })
    expect(await planVersionById(race.official.id), 'written back on a version').toMatchObject({
      round: 1,
      replacedAt: expect.any(String),
    })

    // So the next replace starts round 3 instead of colliding with round 2's 1.0.0.
    const again = await openReplace(race.planId)
    await again.settle()
    expect(again.result.round, 'the next replace').toBe(3)
  }, 60_000)

  it('refuses an overlapping pointer write to a version the replace archived (R3)', async () => {
    // Both members of the class: the stored pointer written again (the old Official), and a move
    // to another imported version the replace stamped.
    for (const target of ['official', 'candidate'] as const) {
      const race = await racePlan(`pointer ${target}`)
      const archived = race[target].id
      const replace = await openReplace(race.planId)
      let result!: { docs: unknown[]; errors: { message: string }[] }
      try {
        // The bulk route, which takes no early lock of its own.
        const pointing = fx.payload.update({
          collection: 'lesson-plans',
          where: { id: { equals: race.planId } },
          data: { officialVersion: archived },
          overrideAccess: true,
        })
        expect(await stillPendingAfterWindow(pointing), target).toBe(true)
        await replace.settle()
        result = (await pointing) as unknown as typeof result
      } finally {
        await replace.settle()
      }
      expect(result.docs, target).toEqual([])
      expect(result.errors, target).toEqual([
        expect.objectContaining({ message: expect.stringMatching(/officialVersion/) }),
      ])
      const plan = await planRow(race.planId)
      expect(relId(plan.officialVersion), target).toBe(replace.result.versionId)
      expect(await planVersionById(archived), target).toMatchObject({
        replacedAt: expect.any(String),
      })
    }
  }, 60_000)

  it('keeps a source the replace archived while Save waited to delete it (R2)', async () => {
    const race = await racePlan('save')
    // A Subject-grade administrator edits the imported candidate and saves, deleting the source.
    const token = await startDraft(
      fx.users.subjectAdmin.id,
      'lesson-bundle-versions',
      race.candidate,
      race.planId,
    )
    await setRecoveryContent(fx.payload, race.candidate.id, fx.users.subjectAdmin.id, {
      lessons: { L1: { overview: 'Typed during the replace.' } },
    })
    const replace = await openReplace(race.planId)
    let saved!: Awaited<ReturnType<typeof saveFrom>>
    try {
      const saving = saveFrom(
        'subjectAdmin',
        race.candidate.id,
        'Saved during a replace.',
        undefined,
        {
          token,
          deleteSource: true,
        },
      )
      expect(await stillPendingAfterWindow(saving)).toBe(true)
      await replace.settle()
      saved = await saving
    } finally {
      await replace.settle()
    }
    expect(saved).toMatchObject({ sourceDeleted: false, round: 1 })
    // Still in the archive for its year, not in Recently deleted for 30 days.
    expect(await planVersionById(race.candidate.id)).toMatchObject({
      replacedAt: expect.any(String),
    })
  }, 60_000)

  it('refuses Make Official’s delete-previous when a replace moved the Official meanwhile (R2)', async () => {
    const race = await racePlan('promote')
    const replace = await openReplace(race.planId)
    let status: number | undefined
    try {
      const req = await caller('subjectAdmin')
      req.routeParams = { id: String(race.teacher.id) }
      // The consent names the Official the administrator saw, which the replace is retiring.
      req.query = { deletePrevious: 'true', expectedPreviousOfficialId: String(race.official.id) }
      const promoting = statusOf(makeOfficialEndpoint.handler(req))
      expect(await stillPendingAfterWindow(promoting)).toBe(true)
      await replace.settle()
      status = await promoting
    } finally {
      await replace.settle()
    }
    expect(status).toBe(409)
    expect(relId((await planRow(race.planId)).officialVersion)).toBe(replace.result.versionId)
    expect(await planVersionById(race.official.id)).toMatchObject({
      replacedAt: expect.any(String),
    })
  }, 60_000)

  it('refuses the ordinary delete of a version the replace archived while it waited', async () => {
    // Where the delete waits decides only which refusal it gets, never whether it is refused:
    //   - a person's delete waits first in `refreshMutationAuthority` (it locks the plan before
    //     Payload's access check), so the access `where` then sees the stamp and the version is not
    //     there for them. Payload's `deleteByID` answers a row that a `where` grant excludes with
    //     403 (Forbidden), not 404, and every person's delete grant is a `where`
    //     (`deletableVersionsWhere`), a Site administrator's included;
    //   - a system delete has no such early lock, so its access is never asked; it waits in
    //     `guardOfficialDeletion` and is refused there under the lock (409).
    const cases = [
      ['subjectAdmin', 403],
      ['siteAdmin', 403],
      ['system', 409],
    ] as const
    for (const [who, expected] of cases) {
      const race = await racePlan(`native delete ${who}`)
      const replace = await openReplace(race.planId)
      let status: number | undefined
      try {
        const deleting =
          who === 'system'
            ? statusOf(
                fx.payload
                  .delete({
                    collection: 'lesson-bundle-versions',
                    id: race.candidate.id,
                    overrideAccess: true,
                  })
                  .then(() => ({ status: 200 })),
              )
            : nativeDelete(who, 'lesson-bundle-versions', race.candidate.id)
        expect(await stillPendingAfterWindow(deleting), who).toBe(true)
        await replace.settle()
        status = await deleting
      } finally {
        await replace.settle()
      }
      expect(status, who).toBe(expected)
      expect(await planVersionById(race.candidate.id), who).toMatchObject({
        replacedAt: expect.any(String),
      })
    }
  }, 90_000)

  it('renders a Site administrator’s download when the prewarm it joined skips the replaced version (R7)', async () => {
    const race = await racePlan('export')
    const replace = await openReplace(race.planId)
    await replace.settle()
    const archived = race.official.id
    const db = drizzleOf(fx.payload)
    const jobIds: number[] = []
    const prepare = async () => {
      const req = await caller()
      req.routeParams = { id: String(archived) }
      req.query = { as: 'docx' }
      const response = await exportVersionPrepareEndpoint.handler(req)
      expect(response.status).toBe(202)
      const { jobId } = (await response.json()) as { jobId: number }
      jobIds.push(jobId)
      return jobId
    }
    const status = async (jobId: number) => {
      const req = await caller()
      req.routeParams = { id: String(archived) }
      req.query = { as: 'docx', jobId: String(jobId) }
      const response = await exportVersionStatusEndpoint.handler(req)
      return { status: response.status, body: await response.json() }
    }
    const run = async (id: number) => {
      const { autoRun } = fx.payload.config.jobs
      const runners = typeof autoRun === 'function' ? await autoRun(fx.payload) : autoRun
      await fx.payload.jobs.run({
        allQueues: runners?.[0].allQueues,
        queue: runners?.[0].queue,
        limit: 1,
        where: { id: { equals: id } },
      })
    }
    try {
      // A prewarm queued before the replace, already claimed by the runner, so a download joins it
      // and cannot move it to the interactive queue.
      const prewarm = await fx.payload.jobs.queue({
        task: GENERATE_VERSION_ARTIFACT_SLUG,
        input: { versionId: archived, kind: 'docx' },
        queue: 'default',
      })
      jobIds.push(Number(prewarm.id))
      await db.execute(sql`UPDATE payload_jobs SET processing = true WHERE id = ${prewarm.id}`)
      expect(await prepare()).toBe(prewarm.id)

      // The runner reaches it: the version is replaced, so the prewarm renders nothing.
      await db.execute(sql`UPDATE payload_jobs SET processing = false WHERE id = ${prewarm.id}`)
      await run(Number(prewarm.id))
      // It completed without error (a failed job keeps its row), and Payload deletes a completed
      // job's row (`deleteJobOnComplete`) …
      expect(
        await fx.payload.findByID({
          collection: 'payload-jobs',
          id: prewarm.id,
          depth: 0,
          overrideAccess: true,
          disableErrors: true,
        }),
      ).toBeNull()
      // … with no files, so the poll answers "not found", one of the two answers
      // (`exportClient.ts`: 404 or 409) on which the browser prepares once more.
      expect(await status(Number(prewarm.id))).toEqual({
        status: 404,
        body: { state: 'error', message: 'Export job not found.' },
      })

      // The browser asks again on that answer (`components/exportClient.ts`, one retry): this time
      // the download has its own interactive job, which renders a replaced version.
      const fresh = await prepare()
      expect(fresh).not.toBe(prewarm.id)
      const job = await fx.payload.findByID({
        collection: 'payload-jobs',
        id: fresh,
        depth: 0,
        overrideAccess: true,
      })
      expect(job.queue).toBe(INTERACTIVE_EXPORT_QUEUE)
      await run(fresh)
      expect(await status(fresh)).toEqual({ status: 200, body: { state: 'ready' } })
    } finally {
      if (jobIds.length) {
        await fx.payload.delete({
          collection: 'payload-jobs',
          where: { id: { in: jobIds } },
          overrideAccess: true,
        })
      }
      await deleteExportArtifacts({ scope: versionScope(archived), kind: 'docx' })
    }
  }, 180_000)
})

describe('replace a presentation', () => {
  let deckId: number
  let imported: DeckVersion
  let saved: DeckVersion
  /** A person's versions after their account was deleted: no author (and one has lost its source). */
  let orphaned: DeckVersion
  let orphanedNoSource: DeckVersion
  let incoming: number
  let draftToken: RecoveryToken
  const before = new Map<number, unknown>()
  const DRAFT_TEXT = 'An unsaved presentation note.'

  const deckVersion = (data: Record<string, unknown>) =>
    fx.payload.create({
      collection: 'deck-versions',
      data: { deck: deckId, subjectGrade: fx.subjectGrade.id, ...data } as never,
      overrideAccess: true,
    }) as Promise<DeckVersion>

  /** Save through the real presentation save-as-new endpoint, as `role`, changing the one-liner. */
  async function saveDeckFrom(
    role: RoleKey,
    sourceId: number,
    oneliner: string,
    token?: RecoveryToken,
  ) {
    const source = (await fx.payload.findByID({
      collection: 'deck-versions',
      id: sourceId,
      depth: 0,
      overrideAccess: true,
    })) as DeckVersion
    const save = (DeckVersions.endpoints || []).find(({ path }) => path === '/:id/save-as-new')!
    const req = await caller(role)
    const form = new FormData()
    form.set(
      'data',
      JSON.stringify({ ...source, spec: { ...source.spec, lesson_oneliner: oneliner } }),
    )
    if (token) {
      form.set('recoveryGeneration', String(token.generation))
      form.set('recoveryExpectedRevision', String(token.revision))
    }
    Object.assign(req, {
      headers: new Headers(),
      routeParams: { id: String(source.id) },
      query: {},
      formData: async () => form,
    })
    const response = await save.handler(req)
    const body = await response.json()
    expect(response.status, JSON.stringify(body)).toBe(200)
    return stored('deck-versions', body.id)
  }

  beforeAll(async () => {
    const deck = await fx.payload.create({
      collection: 'decks',
      data: {
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        lessonNumber: 1,
        substrandId: fx.version.meta?.substrand_id ?? '99.1',
        title: `${MARK}Replace presentation`,
        importFingerprint: 'replace-test',
      },
      overrideAccess: true,
    })
    deckId = deck.id
    // A presentation imported before release fingerprints existed: no fingerprint, no author, no
    // source, 1.0.0. That is the only kind of version an import ever made then.
    imported = await deckVersion({ semver: '1.0.0', spec: storeDeckSpec(pilotDeckSpec()) })
    await fx.payload.update({
      collection: 'decks',
      id: deckId,
      data: { officialVersion: imported.id },
      context: { [PREWARM_AFTER_COMMIT]: true },
      overrideAccess: true,
    })
    saved = await deckVersion({
      author: fx.users.editor.id,
      sourceVersion: imported.id,
      semver: '1.0.1',
      spec: storeDeckSpec({ ...pilotDeckSpec(), lesson_oneliner: 'A saved teaching note.' }),
    })
    // Deleting an account clears `author` on that person's versions (review of #795, R2).
    orphaned = await deckVersion({
      sourceVersion: saved.id,
      semver: '1.0.2',
      spec: storeDeckSpec({ ...pilotDeckSpec(), lesson_oneliner: 'A departed teacher’s note.' }),
    })
    orphanedNoSource = await deckVersion({
      semver: '1.0.3',
      spec: storeDeckSpec({ ...pilotDeckSpec(), lesson_oneliner: 'Saved from a deleted version.' }),
    })
    for (const version of [saved, orphaned, orphanedNoSource]) {
      before.set(version.id, await stored('deck-versions', version.id))
    }

    // The teacher's draft on the Official, holding unsaved work.
    draftToken = await startDraft(fx.users.editor.id, 'deck-versions', imported)
    await drizzleOf(fx.payload).execute(sql`
      UPDATE edit_recovery SET content = ${JSON.stringify({ spec: { lesson_oneliner: DRAFT_TEXT } })}::jsonb
      WHERE user_id = ${fx.users.editor.id} AND deck_version_id = ${imported.id}
    `)

    const raw = pilotDeckSpec()
    const result = await inTransaction((req) =>
      replaceSeries(req, deckSeries, deckId, {
        data: { spec: storeDeckSpec(raw) },
        context: { [DECK_IMPORT_CONTENT]: { raw, aids: undefined } },
        parentData: { importFingerprint: 'replace-test-2' },
        parentContext: { [PREWARM_AFTER_COMMIT]: true },
      }),
    )
    expect(result).toMatchObject({
      round: 2,
      previousOfficial: imported.id,
      replaced: [imported.id],
    })
    incoming = result.versionId
  }, 120_000)

  it('keeps the presentation, makes the new one Official as 1.0.0 in round 2', async () => {
    const deck = await fx.payload.findByID({ collection: 'decks', id: deckId, depth: 0 })
    expect(deck.round).toBe(2)
    expect(relId(deck.officialVersion)).toBe(incoming)
    expect(await stored('deck-versions', incoming)).toMatchObject({
      semver: '1.0.0',
      round: 2,
      replacedAt: null,
      releaseFingerprint: expect.any(String),
    })
    expect(await stored('decks', deckId)).toMatchObject({ importFingerprint: 'replace-test-2' })
  })

  it('replaces only the imported version and leaves every person’s version as it was', async () => {
    expect(await stored('deck-versions', imported.id)).toMatchObject({
      replacedAt: expect.any(String),
      round: 1,
    })
    // Including the versions whose author's account is gone: no author does not mean imported.
    for (const [id, snapshot] of before) {
      expect(await stored('deck-versions', id)).toEqual(snapshot)
    }
    const deck = await fx.payload.findByID({ collection: 'decks', id: deckId, depth: 0 })
    expect(versionRoundNote(deckSeries, orphaned, deck.round)).toBe(
      'Based on an older presentation',
    )
  })

  it('hides the replaced presentation version from everyone but Site administrators', async () => {
    const kept = [saved.id, orphaned.id, orphanedNoSource.id, incoming]
    for (const role of ['teacher', 'editor', 'subjectAdmin'] as const) {
      const listed = await listedIds(role, 'deck-versions', { deck: { equals: deckId } })
      if (role === 'teacher') expect(listed).toEqual([incoming])
      else expect(listed).toEqual(expect.arrayContaining(kept))
      expect(listed).not.toContain(imported.id)
    }
    for (const role of ['teacher', 'subjectAdmin'] as const) {
      expect(await readsById(role, 'deck-versions', imported.id)).toBe(false)
    }
    expect(await readsById('siteAdmin', 'deck-versions', imported.id)).toBe(true)
    for (const role of ['siteAdmin', 'subjectAdmin'] as const) {
      expect([403, 404]).toContain(await nativeDelete(role, 'deck-versions', imported.id))
    }
    expect(await stored('deck-versions', imported.id)).toBeDefined()
  })

  it('keeps the teacher’s draft on the replaced Official, which still opens for them', async () => {
    const drafts = await listUnsavedWork(await caller('editor'), fx.users.editor)
    expect(drafts).toContainEqual(
      expect.objectContaining({ versionId: imported.id, collection: 'deck-versions' }),
    )
    const page = editorPage('deck-versions', imported.id)
    expect(await readsById('editor', 'deck-versions', imported.id, { page })).toBe(true)
    // Only there (review of #795, R1): the lesson page reading it by id gets the 404 like everyone.
    expect(await readsById('editor', 'deck-versions', imported.id)).toBe(false)
    expect(
      await readsById('editor', 'deck-versions', imported.id, { page: `/lessons/${fx.plan.id}` }),
    ).toBe(false)
  })

  it('numbers each save within the round it starts from, through the real Save', async () => {
    expect(await saveDeckFrom('editor', incoming, 'Edited the new presentation.')).toMatchObject({
      semver: '1.0.1',
      round: 2,
    })
    expect(await saveDeckFrom('editor', saved.id, 'Edited the older one.')).toMatchObject({
      semver: '1.0.4',
      round: 1,
    })
    // Saving the draft from its replaced base: an older presentation, and the draft is used up.
    const fromDraft = await saveDeckFrom('editor', imported.id, DRAFT_TEXT, draftToken)
    expect(fromDraft).toMatchObject({ semver: '1.0.5', round: 1 })
    expect(relId(fromDraft.author)).toBe(fx.users.editor.id)
    expect(relId(fromDraft.sourceVersion)).toBe(imported.id)
    const drafts = await listUnsavedWork(await caller('editor'), fx.users.editor)
    expect(drafts.map((row) => row.versionId)).not.toContain(imported.id)
    expect(await stored('deck-versions', imported.id)).toMatchObject({
      replacedAt: expect.any(String),
    })
  }, 60_000)
})
