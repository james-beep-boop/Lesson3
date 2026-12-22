import { sql } from '@payloadcms/db-postgres'
import JSZip from 'jszip'
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { readDeckAids, readDeckSpec, storeDeckAids, storeDeckSpec } from '../../src/decks/storage'
import { DECK_IMPORT_CONTENT } from '../../src/decks/versionIdentity'
import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { RELEASE_FINGERPRINT_CONTEXT } from '../../src/fields/identity'
import { rawToBundle } from '../../src/ingest/toBundle'
import { releaseFingerprint } from '../../src/lib/identity/releaseFingerprint'
import { consumeRateLimit } from '../../src/lib/rateLimit'
import { relId } from '../../src/lib/relId'
import type { Deck, DeckVersion, LessonBundleVersion } from '../../src/payload-types'
import { aresUploadRequest, fixtureDeck, importDeckFixture } from '../helpers/aresUpload'
import { drizzleOf } from '../helpers/db'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { HTTP_BASE, login, url } from '../helpers/httpWire'
import { deckUploadZip, pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const ROOT = '/api/v1/classroom'
const raw = { ...withAresIds(pilotBundle), FINAL_EXPLANATION: {}, SUMMARY_TABLE: {} }
const unitId = raw.META.unitId
const lessonId = raw.LESSONS[0]!.lessonId
const withoutDeck = raw.LESSONS[1]!.lessonId
const docPath = (id = unitId, doc = 'lessonSequence', query = '?format=docx') =>
  `${ROOT}/units/${id}/documents/${doc}${query}`
const deckPath = (id = lessonId, query = '?format=pptx') =>
  `${ROOT}/lessons/${id}/presentation${query}`
const aidsPath = (id = lessonId) => `${ROOT}/lessons/${id}/aids`

let fx: RoleFixture
let official: LessonBundleVersion
let deck: Deck
let deckVersion: DeckVersion
let teacher: string
let admin: string

const read = (path: string, token = teacher) =>
  fetch(url(path), { headers: token ? { Cookie: `payload-token=${token}` } : {} })
const pointPlan = (versionId: number) =>
  fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: versionId },
  })
const pointDeck = (versionId: number) =>
  fx.payload.update({ collection: 'decks', id: deck.id, data: { officialVersion: versionId } })

async function planVersion(semver: string, imported: boolean, sourceVersion?: number) {
  const input = { ...raw, META: { ...raw.META, titleDoc: `${MARK}Classroom plan ${semver}` } }
  return fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...rawToBundle(input),
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver,
      sourceVersion,
      author: imported ? undefined : fx.users.editor.id,
    } as never,
    context: imported ? { [RELEASE_FINGERPRINT_CONTEXT]: releaseFingerprint(input) } : {},
  })
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  teacher = await login(fx.users.teacher.email, fx.password)
  admin = await login(fx.users.siteAdmin.email, fx.password)
  official = await planVersion('2.0.0', true)
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: {
      aresUnitId: unitId,
      aresLessons: raw.LESSONS.map((lesson) => ({ lessonId: lesson.lessonId })),
      officialVersion: official.id,
    },
  })
  const spec = pilotDeckSpec()
  const aids = {
    aids: [
      {
        kind: 'reference_sheet',
        title: 'Cell structures',
        slide: spec.slides[0]!.title,
        intro: 'Compare the structures.',
        sections: [{ heading: 'Cell parts', cards: ['Nucleus', 'Membrane'] }],
      },
    ],
  }
  const upload = aresUploadRequest(HTTP_BASE, { Authorization: `JWT ${admin}` })
  const zip = await JSZip.loadAsync(await (await deckUploadZip({ 1: spec })).arrayBuffer())
  zip.file('L1.aids.json', JSON.stringify(aids))
  const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'classroom.zip')
  const report = await importDeckFixture(upload, [file], fx.plan.id)
  expect(report.imported).toContain(report.rows.find(({ kind }) => kind === 'lesson-deck')?.id)
  deck = await fixtureDeck(fx.payload, fx.plan.id, 1)
  deckVersion = await fx.payload.findByID({
    collection: 'deck-versions',
    id: relId(deck.officialVersion)!,
    depth: 0,
    showHiddenFields: true,
  })
})

afterAll(async () => {
  await fx?.teardown()
})

async function expectError(path: string, status: number, error: string, token = teacher) {
  const res = await read(path, token)
  expect(res.status, path).toBe(status)
  expect(await res.json()).toEqual({ error })
}

type VersionEntry = { version: string; tag: string; matchesAresRelease: boolean }
type Unit = {
  unitId: string
  lessonPlan: VersionEntry & { documents: string[] }
  lessons: {
    lessonId: string
    presentation: (VersionEntry & { ready: boolean; hasAids: boolean; checks: null }) | null
  }[]
}

async function current(token?: string) {
  const res = await read(`${ROOT}/current`, token)
  expect(res.status, await res.clone().text()).toBe(200)
  const body = (await res.json()) as { units: Unit[] }
  const unit = body.units.find((candidate) => candidate.unitId === unitId)!
  expect(unit).toBeDefined()
  return {
    unit,
    presentation: unit.lessons.find((lesson) => lesson.lessonId === lessonId)?.presentation,
  }
}

it('requires sign-in for the catalogue and each download', async () => {
  for (const path of [`${ROOT}/current`, docPath(), deckPath(), aidsPath()]) {
    await expectError(path, 401, 'not_signed_in', '')
  }
})

it('distinguishes an absent unit, lesson, Official presentation, or deliverable from bad input', async () => {
  for (const path of [
    docPath('missing'),
    docPath(unitId, 'finalExplanation'),
    deckPath('missing'),
    aidsPath('missing'),
    deckPath(withoutDeck),
    aidsPath(withoutDeck),
  ])
    await expectError(path, 404, 'not_found')
  for (const path of [
    docPath(unitId, 'constructor'),
    docPath(unitId, 'lessonSequence', '?format=zip'),
    docPath(unitId, 'lessonSequence', ''),
    deckPath(lessonId, '?format=docx'),
    deckPath(lessonId, '?format=pdf&format=pptx'),
  ])
    await expectError(path, 400, 'bad_request')
})

async function expectPreparing(response: Response) {
  expect(response.status, await response.clone().text()).toBe(202)
  const retryAfterSeconds = Number(response.headers.get('retry-after'))
  expect(retryAfterSeconds).toBeGreaterThan(0)
  expect(await response.json()).toEqual({ state: 'preparing', retryAfterSeconds })
}

async function waitForFile(path: string, token = teacher) {
  let file: Response | undefined
  await expect
    .poll(
      async () => {
        const res = await read(path, token)
        if (res.status === 200) file = res
        else await res.body?.cancel()
        return res.status
      },
      { timeout: 120_000, interval: 5000 },
    )
    .toBe(200)
  return file!
}

it('prepares a cold document and aids ZIP, then serves all file types with the listed ETag', async () => {
  const { unit, presentation } = await current()
  expect(unit).toMatchObject({ subject: fx.subject.name, grade: fx.subjectGrade.grade })
  expect(unit.lessonPlan).toMatchObject({ version: official.semver, matchesAresRelease: true })
  expect(unit.lessonPlan.documents).toContain('lessonSequence')
  expect(unit.lessonPlan.documents).not.toContain('finalExplanation')
  expect(unit.lessons.find((lesson) => lesson.lessonId === withoutDeck)?.presentation).toBeNull()
  expect(presentation).toMatchObject({
    version: '1.0.0',
    matchesAresRelease: true,
    checks: null,
    hasAids: true,
  })

  // Creating the Official version through the Local API as the system leaves its export cold.
  await expectPreparing(await read(docPath()))
  await expectPreparing(await read(aidsPath()))
  for (const [path, tag, suffix, magic] of [
    [docPath(), unit.lessonPlan.tag, 'docx', 'PK'],
    [docPath(unitId, 'lessonSequence', '?format=pdf'), unit.lessonPlan.tag, 'pdf', '%PDF-'],
    [deckPath(), presentation!.tag, 'pptx', 'PK'],
    [deckPath(lessonId, '?format=pdf'), presentation!.tag, 'pdf', '%PDF-'],
    [aidsPath(), presentation!.tag, 'zip', 'PK'],
  ]) {
    const file = await waitForFile(path)
    expect(file.headers.get('etag')).toBe(tag)
    expect(file.headers.get('content-disposition')).toMatch(
      new RegExp(`^attachment; filename=".*\\.${suffix}"$`),
    )
    const bytes = Buffer.from(await file.arrayBuffer())
    expect(bytes.subarray(0, magic.length).toString()).toBe(magic)
    if (suffix === 'zip')
      expect(Object.keys((await JSZip.loadAsync(bytes)).files)).not.toHaveLength(0)
  }
  expect((await current()).presentation?.ready).toBe(true)
})

it('serves only the Official pointers, and flags local edits and newer waiting releases', async () => {
  const local = await planVersion('2.0.1', false, official.id)
  const rawSpec = readDeckSpec(deckVersion.spec) as Record<string, unknown>
  const aids = readDeckAids(deckVersion.aids)
  const deckCopy = (semver: string, imported: boolean) => {
    const raw = { ...rawSpec, lesson_title_short: imported ? 'An ARES update' : 'A local update' }
    return fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver,
        sourceVersion: deckVersion.id,
        author: imported ? undefined : fx.users.editor.id,
        spec: storeDeckSpec(raw),
        ...(imported ? storeDeckAids(aids) : {}),
      } as never,
      context: imported ? { [DECK_IMPORT_CONTENT]: { raw, aids } } : {},
    })
  }
  const localDeck = await deckCopy('1.0.1', false)
  const before = await current(admin)
  expect(before.unit.lessonPlan.version).toBe(official.semver)
  expect(before.presentation?.version).toBe(deckVersion.semver)
  for (const [path, tag] of [
    [`${docPath()}&version=${local.id}`, before.unit.lessonPlan.tag],
    [`${deckPath()}&deckVersion=${localDeck.id}&planVersion=${local.id}`, before.presentation!.tag],
  ]) {
    const file = await waitForFile(path, admin)
    expect(file.headers.get('etag')).toBe(tag)
    await file.arrayBuffer()
  }
  await pointPlan(local.id)
  const planOnly = await current()
  expect(planOnly.presentation?.version).toBe(deckVersion.semver)
  expect(planOnly.presentation?.tag).not.toBe(before.presentation?.tag)
  await pointDeck(localDeck.id)
  const changed = await current()
  expect(changed.unit.lessonPlan).toMatchObject({
    version: local.semver,
    matchesAresRelease: false,
  })
  expect(changed.presentation).toMatchObject({
    version: localDeck.semver,
    matchesAresRelease: false,
    hasAids: false,
  })
  await expectError(aidsPath(), 404, 'not_found')
  expect(changed.unit.lessonPlan.tag).not.toBe(before.unit.lessonPlan.tag)
  expect(changed.presentation?.tag).not.toBe(before.presentation?.tag)

  await planVersion('3.0.0', true, official.id)
  await deckCopy('2.0.0', true)
  await pointPlan(official.id)
  await pointDeck(deckVersion.id)
  const waiting = await current()
  expect(waiting.unit.lessonPlan).toMatchObject({
    version: official.semver,
    tag: before.unit.lessonPlan.tag,
    matchesAresRelease: false,
  })
  expect(waiting.presentation).toMatchObject({
    version: deckVersion.semver,
    tag: before.presentation?.tag,
    matchesAresRelease: false,
  })
})

it('answers 503 with a retry time when the existing export budget is used up', async () => {
  const cold = await planVersion('3.0.1', false, official.id)
  await pointPlan(cold.id)
  const id = String(fx.users.teacher.id)
  const req = await createLocalReq({}, fx.payload)
  try {
    // Use the production budget so the test does not depend on its configured size.
    while ((await consumeRateLimit(req, 'export', id)).ok) {
      // Each call consumes one export in the current window.
    }
    const res = await read(docPath())
    expect(res.status).toBe(503)
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await res.json()).toEqual({ error: 'busy' })
  } finally {
    await drizzleOf(fx.payload).execute(
      sql`DELETE FROM rate_limit_counters WHERE bucket_key = ${`export:${id}`}`,
    )
    await pointPlan(official.id)
  }
})
