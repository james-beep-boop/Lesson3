/**
 * Issue 770 over the wire: replaced versions are hidden from everyone but Site administrators, and
 * Manage → Replaced plans and presentations (`endpoints/replacedItems.ts`) is Site-administrator-only,
 * asks for the password, and deletes through the normal delete.
 *
 * The replace itself runs through `replaceSeries` with the Local API on the same database the app
 * serves, exactly as an upload will (#771, #772).
 */
import { createHash } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, commitTransaction, initTransaction, killTransaction } from 'payload'
import type { PayloadRequest } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import { DECK_IMPORT_CONTENT } from '../../src/decks/versionIdentity'
import { RELEASE_FINGERPRINT_CONTEXT } from '../../src/fields/identity'
import { PREWARM_AFTER_COMMIT } from '../../src/jobs/prewarmDeckArtifacts'
import type { DeletedItem } from '../../src/lib/deletedItems'
import { start } from '../../src/lib/editRecovery/kernel'
import type { ReplacedItem } from '../../src/lib/replacedItems'
import { MAX_REPLACED_DELETE_ITEMS } from '../../src/lib/replacedItemsLimits'
import { replaceSeries } from '../../src/lib/replaceSeries'
import { deckSeries, planSeries } from '../../src/lib/versionSeries'
import type { DeckVersion, LessonBundleVersion } from '../../src/payload-types'
import { drizzleOf, rowsOf } from '../helpers/db'
import {
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { setRecoveryContent } from '../helpers/editRecovery'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const api = `${process.env.E2E_BASE_URL ?? 'http://app:3000'}/api`
const NON_SITE_ADMINS = ['teacher', 'editor', 'subjectAdmin'] as const
const tokens: Partial<Record<RoleKey, string>> = {}
let fx: RoleFixture

let planId: number
let deckId: number
/** Imported versions the replace hid. */
let hiddenPlan: number[]
let hiddenDeck: number
/** Versions that stay visible: a person's own save, and each new Official. */
let teacherSave: number
let newPlan: number
let newDeck: number

function wire(path: string, role?: RoleKey, method = 'GET', body?: unknown) {
  const headers: Record<string, string> = {}
  if (role) headers.Authorization = `JWT ${tokens[role]}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  return fetch(api + path, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

const key = (kind: string, id: number) => `${kind}:${id}`
const mine = () =>
  new Set([
    ...hiddenPlan.map((id) => key(planSeries.versions, id)),
    key(deckSeries.versions, hiddenDeck),
  ])

/** The whole Manage list, as a Site administrator sees it. */
async function everything(): Promise<ReplacedItem[]> {
  const response = await wire('/replaced-items', 'siteAdmin')
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  return (await response.json()).items
}

/** This run's entries in the Manage list. */
const ours = async () => (await everything()).filter((item) => mine().has(key(item.kind, item.id)))

const deleteSelected = (role?: RoleKey, body?: unknown) =>
  wire('/replaced-items/delete', role, 'POST', body)
const planTarget = (id: number) => ({ kind: planSeries.versions, id })
const deckTarget = (id: number) => ({ kind: deckSeries.versions, id })
const empty = (role?: RoleKey, body?: unknown) => wire('/replaced-items/empty', role, 'POST', body)

async function listedIds(role: RoleKey, collection: string, parentKey: string, parent: number) {
  const response = await wire(
    `/${collection}?where[${parentKey}][equals]=${parent}&depth=0&limit=100`,
    role,
  )
  expect(response.status).toBe(200)
  return ((await response.json()).docs as { id: number }[]).map(({ id }) => id)
}

async function replaceAs(run: (req: PayloadRequest) => Promise<unknown>) {
  const req = await createLocalReq(
    { user: { ...fx.users.siteAdmin, collection: 'users' } },
    fx.payload,
  )
  expect(await initTransaction(req)).toBe(true)
  try {
    const result = await run(req)
    await commitTransaction(req)
    return result as Awaited<ReturnType<typeof replaceSeries>>
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

const fingerprint = (n: number) => `ares-content-v1:sha256:${MARK}wire${n}`.padEnd(80, '0')

/** The Teacher with editing access's draft on a version, holding typed work, as the editor makes it. */
async function draftOn(
  collection: 'lesson-bundle-versions' | 'deck-versions',
  version: { id: number; updatedAt: string },
  text: unknown,
) {
  const started = await start({ payload: fx.payload, transactionID: undefined } as never, {
    userId: fx.users.editor.id,
    sourceVersionId: version.id,
    collection,
    ...(collection === planSeries.versions ? { lessonPlanId: planId } : {}),
    sourceUpdatedAt: version.updatedAt,
    schemaVersion: 'sv-1',
  })
  expect(started.ok).toBe(true)
  await setRecoveryContent(fx.payload, version.id, fx.users.editor.id, text, collection)
}
const PLAN_DRAFT = { lessons: { L1: { overview: 'Typed before the replace.' } } }
const DECK_DRAFT = { slides: { s1: { notes: 'Typed on the presentation before the replace.' } } }
/** The replaced plan Official the editor's draft is on. */
let draftedPlan: number

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of ['siteAdmin', ...NON_SITE_ADMINS] as const) {
    const response = await fetch(api + '/users/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: fx.users[role].email, password: fx.password }),
    })
    expect(response.status).toBe(200)
    tokens[role] = (await response.json()).token
  }

  // A plan with two ARES releases and a teacher's save from the Official.
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Wire replace plan`, subjectGrade: fx.subjectGrade.id },
    overrideAccess: true,
  })
  planId = plan.id
  const content = () => {
    const bundle = minimalBundleContent()
    return { ...bundle, meta: { ...bundle.meta, substrand_id: `99.8.${planId}` } }
  }
  const planVersion = async (semver: string, extra: Record<string, unknown>, fp?: string) =>
    (await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...content(),
        lessonPlan: planId,
        subjectGrade: fx.subjectGrade.id,
        semver,
        title: `${MARK}Wire replace ${semver}`,
        ...extra,
      } as never,
      ...(fp ? { context: { [RELEASE_FINGERPRINT_CONTEXT]: fp } } : {}),
      overrideAccess: true,
    })) as LessonBundleVersion
  const v100 = await planVersion('1.0.0', {}, fingerprint(1))
  const v200 = await planVersion('2.0.0', { sourceVersion: v100.id }, fingerprint(2))
  await fx.payload.update({
    collection: 'lesson-plans',
    id: planId,
    data: { officialVersion: v200.id },
    overrideAccess: true,
  })
  teacherSave = (
    await planVersion('2.0.1', { sourceVersion: v200.id, author: fx.users.teacher.id })
  ).id
  // The Teacher with editing access was editing the Official when the upload replaced it.
  await draftOn(planSeries.versions, v200, PLAN_DRAFT)
  draftedPlan = v200.id

  const planResult = await replaceAs((req) =>
    replaceSeries(req, planSeries, planId, {
      data: { ...content(), title: `${MARK}Wire replace rewritten` },
      context: { [RELEASE_FINGERPRINT_CONTEXT]: fingerprint(3) },
    }),
  )
  expect(planResult.replaced).toEqual([v100.id, v200.id].sort((a, b) => a - b))
  hiddenPlan = planResult.replaced
  newPlan = planResult.versionId

  // A presentation: an imported version (no author) replaced by a new one.
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      lessonNumber: 1,
      substrandId: fx.version.meta?.substrand_id ?? '99.1',
      title: `${MARK}Wire replace presentation`,
      importFingerprint: 'wire-replace-test',
    },
    overrideAccess: true,
  })
  deckId = deck.id
  const imported = (await fx.payload.create({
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
  await draftOn(deckSeries.versions, imported, DECK_DRAFT)
  const raw = pilotDeckSpec()
  const deckResult = await replaceAs((req) =>
    replaceSeries(req, deckSeries, deckId, {
      data: { spec: storeDeckSpec(raw) },
      context: { [DECK_IMPORT_CONTENT]: { raw, aids: undefined } },
      parentContext: { [PREWARM_AFTER_COMMIT]: true },
    }),
  )
  expect(deckResult.replaced).toEqual([imported.id])
  hiddenDeck = imported.id
  newDeck = deckResult.versionId
}, 180_000)

afterAll(async () => {
  await fx?.teardown()
})

it('hides replaced versions from every role but Site administrators, by id and in lists', async () => {
  const planList = (role: RoleKey) =>
    listedIds(role, 'lesson-bundle-versions', 'lessonPlan', planId)
  const deckList = (role: RoleKey) => listedIds(role, 'deck-versions', 'deck', deckId)

  for (const role of NON_SITE_ADMINS) {
    for (const id of hiddenPlan) {
      expect((await wire(`/lesson-bundle-versions/${id}`, role)).status, role).toBe(404)
    }
    expect((await wire(`/deck-versions/${hiddenDeck}`, role)).status, role).toBe(404)
    expect(
      (await planList(role)).sort((a, b) => a - b),
      role,
    ).toEqual((role === 'teacher' ? [newPlan] : [teacherSave, newPlan]).sort((a, b) => a - b))
    expect(await deckList(role), role).toEqual([newDeck])
    // Editing access in this subject-grade still allows reading a person's saved version.
    expect((await wire(`/lesson-bundle-versions/${teacherSave}`, role)).status, role).toBe(
      role === 'teacher' ? 404 : 200,
    )
  }

  for (const id of hiddenPlan) {
    const response = await wire(`/lesson-bundle-versions/${id}`, 'siteAdmin')
    expect(response.status).toBe(200)
    expect((await response.json()).replacedAt).toEqual(expect.any(String))
  }
  expect((await wire(`/deck-versions/${hiddenDeck}`, 'siteAdmin')).status).toBe(200)
  expect((await planList('siteAdmin')).sort((a, b) => a - b)).toEqual(
    [...hiddenPlan, teacherSave, newPlan].sort((a, b) => a - b),
  )
  expect((await deckList('siteAdmin')).sort((a, b) => a - b)).toEqual(
    [hiddenDeck, newDeck].sort((a, b) => a - b),
  )
  // Signed out reads nothing at all.
  expect((await wire(`/lesson-bundle-versions/${hiddenPlan[0]}`)).status).toBe(401)
}, 60_000)

// Review of #795, R1: the draft's owner reaches its replaced base through the editor's own
// operations only. Every other read by id, export and download is the same 404 as for anyone else.
it('opens a draft whose base was replaced only through the editor, never as a read or download', async () => {
  // Even the draft's owner: the native read, the stored-version preview, an export and a download.
  for (const path of [
    `/lesson-bundle-versions/${draftedPlan}`,
    `/lesson-bundle-versions/${draftedPlan}/preview`,
    `/lesson-bundle-versions/${draftedPlan}/export/status?as=docx&jobId=1`,
    `/deck-versions/${hiddenDeck}`,
    `/decks/${deckId}/download?deckVersion=${hiddenDeck}`,
  ]) {
    expect((await wire(path, 'editor')).status, path).toBe(404)
  }
  expect(
    (await wire(`/lesson-bundle-versions/${draftedPlan}/export?as=docx`, 'editor', 'POST')).status,
  ).toBe(404)

  // The editor's recovery read still brings the typed work back, for plans and presentations.
  const planDraft = await wire(`/lesson-bundle-versions/${draftedPlan}/recovery`, 'editor')
  expect(planDraft.status).toBe(200)
  expect((await planDraft.json()).capture).toMatchObject({ content: PLAN_DRAFT })
  const deckDraft = await wire(`/deck-versions/${hiddenDeck}/recovery`, 'editor')
  expect(deckDraft.status).toBe(200)
  expect((await deckDraft.json()).capture).toMatchObject({ content: DECK_DRAFT })

  // Someone with no draft on it gets the 404 from the recovery read too.
  expect(
    (await wire(`/lesson-bundle-versions/${draftedPlan}/recovery`, 'subjectAdmin')).status,
  ).toBe(404)
}, 60_000)

it('refuses the ordinary delete of a replaced version, for every role', async () => {
  // Only Manage → Replaced plans and presentations (with the password) or the purge removes one.
  const targets = [
    ...hiddenPlan.map((id) => `/lesson-bundle-versions/${id}`),
    `/deck-versions/${hiddenDeck}`,
  ]
  for (const path of targets) {
    for (const role of ['siteAdmin', ...NON_SITE_ADMINS] as const) {
      expect([403, 404], `${role} ${path}`).toContain((await wire(path, role, 'DELETE')).status)
    }
    expect([401, 403], path).toContain((await wire(path, undefined, 'DELETE')).status)
    expect((await wire(path, 'siteAdmin')).status, path).toBe(200)
  }
}, 60_000)

it('lets only Site administrators list and delete replaced versions', async () => {
  const [first, second] = hiddenPlan as [number, number]
  const password = { password: fx.password }
  const selectedItems = [planTarget(first), deckTarget(hiddenDeck)]
  const selectedBody = { ...password, items: selectedItems }

  // Signed out.
  expect((await wire('/replaced-items')).status).toBe(401)
  expect((await deleteSelected(undefined, selectedBody)).status).toBe(401)
  expect((await empty(undefined, password)).status).toBe(401)
  // Every other role, even with the right password.
  for (const role of NON_SITE_ADMINS) {
    expect((await wire('/replaced-items', role)).status, role).toBe(403)
    expect((await deleteSelected(role, selectedBody)).status, role).toBe(403)
    expect((await empty(role, password)).status, role).toBe(403)
  }

  const listed = await ours()
  expect(listed.map(({ kind, id }) => key(kind, id)).sort()).toEqual(
    [
      key(planSeries.versions, first),
      key(planSeries.versions, second),
      key(deckSeries.versions, hiddenDeck),
    ].sort(),
  )
  expect(listed.find(({ id, kind }) => id === first && kind === planSeries.versions)).toMatchObject(
    {
      version: '1.0.0',
      daysLeft: 365,
      href: `/lessons/${planId}?version=${first}`,
    },
  )

  expect((await deleteSelected('siteAdmin', { items: selectedItems })).status).toBe(400)
  for (const items of [
    undefined,
    {},
    [],
    [null],
    [{ kind: 'lesson-plans', id: first }],
    [{ kind: planSeries.versions, id: 'nope' }],
    [{ kind: planSeries.versions, id: { id: first } }],
    [planTarget(0)],
    [planTarget(1.5)],
    [planTarget(2_147_483_648)],
    [planTarget(first), planTarget(first)],
    Array.from({ length: MAX_REPLACED_DELETE_ITEMS + 1 }, (_, i) => planTarget(i + 1)),
  ]) {
    expect((await deleteSelected('siteAdmin', { ...password, items })).status).toBe(400)
  }
  expect((await empty('siteAdmin')).status).toBe(400)
  const wrong = await deleteSelected('siteAdmin', { ...selectedBody, password: 'not-it' })
  expect(wrong.status).toBe(401)
  expect(await wrong.json()).toMatchObject({
    errors: [expect.objectContaining({ message: 'That password is not correct.' })],
  })

  // An unknown id in the same collection, or a current version in the second collection, rolls
  // back the whole request, including any deletions and holds made before the missing row.
  const heldItems = async (role: RoleKey) => {
    const response = await wire('/recently-deleted', role)
    expect(response.status).toBe(200)
    return ((await response.json()).items as DeletedItem[]).filter((item) =>
      item.title.includes(MARK),
    )
  }
  for (const unavailable of [planTarget(2_000_000_000), deckTarget(newDeck)]) {
    const response = await deleteSelected('siteAdmin', {
      ...password,
      items: [planTarget(first), unavailable],
    })
    expect(response.status).toBe(404)
    expect(await ours()).toEqual(listed)
    expect(await heldItems('siteAdmin')).toEqual([])
  }

  // The two kinds share one password check. Count the attempts for this fixture account.
  const target = createHash('sha256').update(fx.users.siteAdmin.email.toLowerCase()).digest('hex')
  const attempts = async () => {
    const result = await drizzleOf(fx.payload).execute(sql`
      SELECT count, window_start
      FROM rate_limit_counters WHERE bucket_key LIKE ${`login:%:${target}`}
    `)
    const rows = rowsOf<{ count: number; window_start: string }>(result)
    expect(rows).toHaveLength(1)
    return rows[0]!
  }
  const expectOneAttempt = async (before: Awaited<ReturnType<typeof attempts>>) => {
    const after = await attempts()
    expect(after.count).toBe(after.window_start === before.window_start ? before.count + 1 : 1)
  }
  const before = await attempts()
  const selected = await deleteSelected('siteAdmin', selectedBody)
  expect(selected.status).toBe(200)
  expect(await selected.json()).toEqual({ ok: true, deleted: 2 })
  await expectOneAttempt(before)
  expect((await ours()).map(({ kind, id }) => key(kind, id))).toEqual([
    key(planSeries.versions, second),
  ])
  for (const { kind, id } of selectedItems) {
    expect((await wire(`/${kind}/${id}`, 'siteAdmin')).status).toBe(404)
  }
  expect(await heldItems('siteAdmin')).toEqual(
    expect.arrayContaining(
      selectedItems.map(({ kind }) =>
        expect.objectContaining({ kind, version: '1.0.0', deletedBy: fx.users.siteAdmin.name }),
      ),
    ),
  )
  expect(await heldItems('siteAdmin')).toHaveLength(2)
  // Held, it stays a Site administrator's: the Subject-grade administrator, who sees the ordinary
  // versions of their grade there, does not see it.
  expect(await heldItems('subjectAdmin')).toEqual([])

  // Delete everything removes every replaced version. This suite runs on a disposable database;
  // refuse rather than remove anything this run did not make.
  const all = await everything()
  expect(all.map((item) => key(item.kind, item.id)).filter((k) => !mine().has(k))).toEqual([])
  const beforeEmpty = await attempts()
  const emptied = await empty('siteAdmin', password)
  expect(emptied.status).toBe(200)
  expect((await emptied.json()).deleted).toBe(all.length)
  await expectOneAttempt(beforeEmpty)
  expect(await ours()).toEqual([])
  // The new Officials and the teacher's save are untouched.
  expect((await wire(`/lesson-bundle-versions/${newPlan}`, 'teacher')).status).toBe(200)
  expect((await wire(`/lesson-bundle-versions/${teacherSave}`, 'editor')).status).toBe(200)
  expect((await wire(`/deck-versions/${newDeck}`, 'teacher')).status).toBe(200)
}, 60_000)
