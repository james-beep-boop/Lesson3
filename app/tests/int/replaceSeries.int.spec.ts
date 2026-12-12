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
import { combinePreviewEndpoint } from '../../src/endpoints/combinePreview'
import { recentlyDeletedEndpoints } from '../../src/endpoints/recentlyDeleted'
import { saveAsNewEndpoint } from '../../src/endpoints/versionEdit'
import { RELEASE_FINGERPRINT_CONTEXT } from '../../src/fields/identity'
import { PREWARM_AFTER_COMMIT } from '../../src/jobs/prewarmDeckArtifacts'
import { purgeReplacedItems } from '../../src/jobs/purgeDeletedItems'
import { listDeletedItems, storedDocs, type DeletedKind } from '../../src/lib/deletedItems'
import { findDraftCombineSuggestion } from '../../src/lib/editRecovery/draftCombineSuggestion'
import { start } from '../../src/lib/editRecovery/kernel'
import { listUnsavedWork } from '../../src/lib/editRecovery/unsavedWork'
import { relId } from '../../src/lib/relId'
import { deleteReplaced, listReplacedItems } from '../../src/lib/replacedItems'
import { replaceSeries } from '../../src/lib/replaceSeries'
import { nextSemverForPlan } from '../../src/lib/semver'
import { deckSeries, planSeries, versionRoundNote } from '../../src/lib/versionSeries'
import type { DeckVersion, LessonBundleVersion } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import { setRecoveryContent } from '../helpers/editRecovery'
import {
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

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

/** Whether `role` can read this version by id with their own access (Payload's 404 otherwise). */
async function readsById(
  role: RoleKey,
  collection: 'lesson-bundle-versions' | 'deck-versions',
  id: number,
) {
  try {
    await fx.payload.findByID({
      collection,
      id,
      depth: 0,
      overrideAccess: false,
      user: fx.users[role],
    })
    return true
  } catch (error) {
    expect((error as { status?: number }).status).toBe(404)
    return false
  }
}

async function listedIds(
  role: RoleKey,
  collection: 'lesson-bundle-versions' | 'deck-versions',
  where: object,
) {
  const { docs } = await fx.payload.find({
    collection,
    where: where as never,
    depth: 0,
    pagination: false,
    overrideAccess: false,
    user: fx.users[role],
  })
  return docs.map((doc) => doc.id)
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
): Promise<LessonBundleVersion> {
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
  req.formData = async () => form
  req.routeParams = { id: String(source.id) }
  req.query = {}
  const response = await saveAsNewEndpoint.handler(req)
  const body = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(200)
  return planVersionById(body.id)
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
    expect(await readsById('editor', 'lesson-bundle-versions', v200.id)).toBe(true)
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
    expect(body.base).toEqual({ id: v200.id, semver: '2.0.0' })
    expect(body.plan).toMatchObject({ ok: true, ancestry: 'three-way', conflicts: [] })
  })

  it('refuses to make a replaced version Official again', async () => {
    await expect(
      fx.payload.update({
        collection: 'lesson-plans',
        id: planId,
        data: { officialVersion: v200.id },
        overrideAccess: false,
        user: fx.users.siteAdmin,
      }),
    ).rejects.toThrow(/replaced version cannot be made Official/)
    const plan = await fx.payload.findByID({ collection: 'lesson-plans', id: planId, depth: 0 })
    expect(relId(plan.officialVersion)).toBe(incoming)
  })

  it('numbers each save within the round of the version it starts from', async () => {
    const fromNew = await saveFrom('editor', incoming, 'Edited the new plan.')
    expect(fromNew).toMatchObject({ semver: '1.0.1', round: 2 })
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

describe('replace a presentation', () => {
  let deckId: number
  let imported: DeckVersion
  let saved: DeckVersion
  let incoming: number
  let savedBefore: unknown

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
    imported = (await fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck: deckId,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.0',
        spec: storeDeckSpec(pilotDeckSpec()),
      } as never,
      overrideAccess: true,
    })) as DeckVersion
    await fx.payload.update({
      collection: 'decks',
      id: deckId,
      data: { officialVersion: imported.id },
      context: { [PREWARM_AFTER_COMMIT]: true },
      overrideAccess: true,
    })
    saved = (await fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck: deckId,
        subjectGrade: fx.subjectGrade.id,
        author: fx.users.editor.id,
        sourceVersion: imported.id,
        semver: '1.0.1',
        spec: storeDeckSpec({ ...pilotDeckSpec(), lesson_oneliner: 'A saved teaching note.' }),
      } as never,
      overrideAccess: true,
    })) as DeckVersion
    savedBefore = await stored('deck-versions', saved.id)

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
    })
    expect(await stored('decks', deckId)).toMatchObject({ importFingerprint: 'replace-test-2' })
  })

  it('replaces only the imported version and leaves the person’s version as it was', async () => {
    expect(await stored('deck-versions', imported.id)).toMatchObject({
      replacedAt: expect.any(String),
      round: 1,
    })
    expect(await stored('deck-versions', saved.id)).toEqual(savedBefore)
    const deck = await fx.payload.findByID({ collection: 'decks', id: deckId, depth: 0 })
    expect(versionRoundNote(deckSeries, saved, deck.round)).toBe('Based on an older presentation')
  })

  it('hides the replaced presentation version from everyone but Site administrators', async () => {
    for (const role of ['teacher', 'editor', 'subjectAdmin'] as const) {
      expect(await readsById(role, 'deck-versions', imported.id)).toBe(false)
      expect(await listedIds(role, 'deck-versions', { deck: { equals: deckId } })).toEqual(
        expect.arrayContaining([saved.id, incoming]),
      )
      expect(await listedIds(role, 'deck-versions', { deck: { equals: deckId } })).not.toContain(
        imported.id,
      )
    }
    expect(await readsById('siteAdmin', 'deck-versions', imported.id)).toBe(true)
  })

  it('numbers saves within the round they start from', async () => {
    expect(await nextSemverForPlan(fx.payload, deckId, undefined, deckSeries)).toBe('1.0.1')
    expect(await nextSemverForPlan(fx.payload, deckId, undefined, deckSeries, 1)).toBe('1.0.2')
  })
})
