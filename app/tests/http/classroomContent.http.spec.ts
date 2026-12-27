import { sql } from '@payloadcms/db-postgres'
import JSZip from 'jszip'
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import type { DeckCheckPosition } from '../../src/decks'
import { readDeckAids, readDeckSpec, storeDeckAids, storeDeckSpec } from '../../src/decks/storage'
import { DECK_IMPORT_CONTENT } from '../../src/decks/versionIdentity'
import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { ARES_RELEASE_CONTEXT, RELEASE_FINGERPRINT_CONTEXT } from '../../src/fields/identity'
import { rawToBundle } from '../../src/ingest/toBundle'
import { releaseFingerprint } from '../../src/lib/identity/releaseFingerprint'
import { consumeRateLimit } from '../../src/lib/rateLimit'
import { relId } from '../../src/lib/relId'
import { stripIds } from '../../src/lib/stripIds'
import type { Deck, DeckVersion, LessonBundleVersion } from '../../src/payload-types'
import { aresUploadRequest, fixtureDeck, importDeckFixture } from '../helpers/aresUpload'
import {
  MAIN,
  makeClassroomKey,
  removeClassroomKeys,
  send,
  withKey,
} from '../helpers/classroomKeyWire'
import { drizzleOf } from '../helpers/db'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { HTTP_BASE, login, url } from '../helpers/httpWire'
import { deckUploadZip, pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const ROOT = '/api/v1/classroom'
const raw = { ...withAresIds(pilotBundle), FINAL_EXPLANATION: {}, SUMMARY_TABLE: {} }
const unitId = raw.META.unitId
const lessonId = raw.LESSONS[0]!.lessonId
const releaseDate = '2026-12-21'
const withoutDeck = raw.LESSONS[1]!.lessonId
const docPath = (id = unitId, doc = 'lessonSequence', query = '?format=docx') =>
  `${ROOT}/units/${id}/documents/${doc}${query}`
const deckPath = (id = lessonId, query = '?format=pptx') =>
  `${ROOT}/lessons/${id}/presentation${query}`
const aidsPath = (id = lessonId) => `${ROOT}/lessons/${id}/aids`
const notesPath = (id = lessonId) => `${ROOT}/lessons/${id}/my-notes`

let fx: RoleFixture
let official: LessonBundleVersion
let deck: Deck
let deckVersion: DeckVersion
let teacher: string
let admin: string
let editing: string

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
      ...forgedApproval(),
    } as never,
    context: imported
      ? {
          [RELEASE_FINGERPRINT_CONTEXT]: releaseFingerprint(input),
          [ARES_RELEASE_CONTEXT]: { date: releaseDate },
        }
      : {},
  })
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  teacher = await login(fx.users.teacher.email, fx.password)
  admin = await login(fx.users.siteAdmin.email, fx.password)
  editing = await login(fx.users.editor.email, fx.password)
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

type VersionEntry = {
  version: string
  tag: string
  matchesAresRelease: boolean
  approvedByCuration: boolean
  aresRelease: { fingerprint: string; date: string | null } | null
}
type Unit = {
  unitId: string
  lessonPlan: VersionEntry & { documents: string[] }
  lessons: {
    lessonId: string
    presentation:
      | (VersionEntry & { ready: boolean; hasAids: boolean; checks: DeckCheckPosition[] | null })
      | null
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

it('requires sign-in for the catalogue, each download and a teacher’s own notes', async () => {
  for (const path of [`${ROOT}/current`, docPath(), deckPath(), aidsPath(), notesPath()]) {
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
    notesPath('missing'),
    notesPath(withoutDeck),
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
  expect(official.curationApprovedAt).toBeFalsy()
  expect(unit.lessonPlan).toMatchObject({
    version: official.semver,
    matchesAresRelease: true,
    approvedByCuration: false,
    aresRelease: { fingerprint: official.releaseFingerprint, date: releaseDate },
  })
  expect(unit.lessonPlan.documents).toContain('lessonSequence')
  expect(unit.lessonPlan.documents).not.toContain('finalExplanation')
  expect(unit.lessons.find((lesson) => lesson.lessonId === withoutDeck)?.presentation).toBeNull()
  expect(presentation).toMatchObject({
    version: '1.0.0',
    matchesAresRelease: true,
    approvedByCuration: false,
    aresRelease: {
      fingerprint: deckVersion.releaseFingerprint,
      date: deckVersion.aresReleaseDate ?? null,
    },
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
  expect((await current()).presentation).toMatchObject({ ready: true, checks: [] })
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
        ...(imported ? { ...storeDeckAids(aids), aresReleaseDate: releaseDate } : {}),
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
    hasAids: true,
  })
  // This version has no handouts, so its ZIP holds the teacher notes only (issue 1315).
  const notes = await waitForFile(aidsPath())
  expect(notes.headers.get('etag')).toBe(changed.presentation!.tag)
  expect(Object.keys((await JSZip.loadAsync(await notes.arrayBuffer())).files)).toEqual([
    'Lesson1_TeacherNotes.docx',
  ])
  await expectError(aidsPath(), 401, 'not_signed_in', '')
  await expectError(aidsPath(withoutDeck), 404, 'not_found')
  // The school key opens it from the school server itself, never on the public port.
  try {
    const key = withKey(await makeClassroomKey(admin))
    expect((await send('GET', aidsPath(), key)).status).toBe(200)
    const refused = await send('GET', aidsPath(), key, undefined, MAIN)
    expect(refused.status, refused.text).toBe(403)
    expect(JSON.parse(refused.text)).toEqual({ error: 'not_from_server' })
  } finally {
    await removeClassroomKeys(fx.payload)
  }
  expect(changed.unit.lessonPlan.tag).not.toBe(before.unit.lessonPlan.tag)
  expect(changed.presentation?.tag).not.toBe(before.presentation?.tag)

  await planVersion('3.0.0', true, official.id)
  const importedDeck = await deckCopy('2.0.0', true)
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
  await pointDeck(importedDeck.id)
  try {
    expect((await current()).presentation?.aresRelease).toEqual({
      fingerprint: importedDeck.releaseFingerprint,
      date: releaseDate,
    })
  } finally {
    await pointDeck(deckVersion.id)
  }
})

it('returns only the caller’s own favorite notes, at the Official positions', async () => {
  const none = { lessonId, favoriteVersion: null }
  const notes = async (token: string) => {
    const res = await waitForFile(notesPath(), token)
    expect(res.headers.get('cache-control')).toContain('no-store')
    return (await res.json()) as {
      officialVersion: string
      favoriteVersion: string
      writtenForOlderVersion: boolean
      slides: { slide: number; pdfPage: number | null; notes: string }[]
    }
  }
  const star = (user: number, version: number) =>
    fx.payload.create({ collection: 'favorites', data: { user, deckVersion: version } as never })
  const withGoals = (semver: string, say: string) => {
    const spec = pilotDeckSpec()
    return fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver,
        sourceVersion: deckVersion.id,
        author: fx.users.editor.id,
        spec: storeDeckSpec({
          ...(readDeckSpec(deckVersion.spec) as Record<string, unknown>),
          goals_notes: { ...spec.goals_notes, say: [say] },
        }),
      } as never,
    })
  }

  expect(await notes(editing)).toEqual(none)
  const mine = await withGoals('1.0.5', 'My own words for this class.')
  await star(fx.users.editor.id, mine.id)
  await star(fx.users.teacher.id, deckVersion.id)

  const saved = await notes(editing)
  expect(saved).toMatchObject({
    lessonId,
    officialVersion: deckVersion.semver,
    favoriteVersion: '1.0.5',
    writtenForOlderVersion: false,
  })
  expect(saved.slides.map(({ slide }) => slide)).toEqual(saved.slides.map((_, index) => index + 1))
  expect(saved.slides[0]).toMatchObject({ slide: 1, pdfPage: 1 })
  expect(saved.slides.some(({ pdfPage }) => pdfPage === null)).toBe(true)
  expect(saved.slides.filter(({ notes: text }) => text.includes('My own words'))).toHaveLength(1)

  // A Teacher without editing access follows Official, and an administrator, who may read every
  // favorite, still gets only their own.
  expect(await notes(teacher)).toEqual(none)
  expect(await notes(admin)).toEqual(none)

  const newer = await withGoals('1.0.6', 'Newer Official words.')
  try {
    await pointDeck(newer.id)
    const older = await notes(editing)
    expect(older).toMatchObject({
      officialVersion: '1.0.6',
      favoriteVersion: '1.0.5',
      writtenForOlderVersion: true,
    })
    expect(older.slides).toEqual(saved.slides)
  } finally {
    await pointDeck(deckVersion.id)
  }
}, 180_000)

async function expectFailedPreparation(path: string) {
  const response = await read(path)
  expect(response.status, await response.clone().text()).toBe(503)
  expect(await response.json()).toEqual({ error: 'preparation_failed' })
  const retryAfter = Number(response.headers.get('retry-after'))
  expect(retryAfter).toBeGreaterThan(0)
  expect(retryAfter).toBeLessThanOrEqual(60)
}

it('backs off when a missing picture prevents slides or complete teacher aids', async () => {
  const spec = pilotDeckSpec()
  const withTable = {
    ...spec,
    slides: spec.slides.map((slide, index) =>
      index === 5
        ? {
            ...slide,
            blocks: [
              {
                type: 'table',
                style: 'normal',
                text: '',
                items: [],
                template: 'none',
                labels: [],
                rows: [
                  ['Cell part', 'Function'],
                  ['Nucleus', 'Controls cell activities'],
                ],
              },
            ],
          }
        : slide,
    ),
  }
  const broken = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.2',
      sourceVersion: deckVersion.id,
      author: fx.users.editor.id,
      spec: storeDeckSpec(withTable),
      ...storeDeckAids(readDeckAids(deckVersion.aids)),
    } as never,
  })
  const {
    docs: [picture],
  } = await fx.payload.find({
    collection: 'supporting-files',
    depth: 0,
    limit: 1,
    sort: '-id',
    where: {
      lessonPlan: { equals: fx.plan.id },
      lessonNumber: { equals: 1 },
      kind: { equals: 'deck-art' },
      title: { equals: spec.hero.art_id },
    },
  })
  if (!picture?.filename) throw new Error('The deck picture was not stored.')
  const setFilename = (filename: string) =>
    fx.payload.db.updateOne({
      collection: 'supporting-files',
      id: picture.id,
      data: { filename },
    })

  try {
    await pointDeck(broken.id)
    // Alter only the row. The app container owns the original file and can still use it after cleanup.
    await setFilename(`missing-classroom-picture-${picture.id}.png`)
    for (const path of [deckPath(), deckPath(lessonId, '?format=pdf'), aidsPath()]) {
      await expectPreparing(await read(path))
      await expect
        .poll(
          async () => {
            const response = await read(path)
            await response.body?.cancel()
            return response.status
          },
          { interval: 250, timeout: 10_000 },
        )
        .toBe(503)
      await expectFailedPreparation(path)
    }
    // The synchronous teacher download can still return the aids without ReferenceFigures.pdf.
    const teacherAids = await read(`/api/decks/${deck.id}/download?as=aids`)
    expect(teacherAids.status).toBe(200)
    const files = await JSZip.loadAsync(await teacherAids.arrayBuffer())
    expect(files.file('ReferenceFigures.pdf')).toBeNull()
    expect(Object.keys(files.files)).not.toHaveLength(0)
  } finally {
    await setFilename(picture.filename)
    await pointDeck(deckVersion.id)
  }
})

it('reports the latest failed document job for its format and retries after the cooldown', async () => {
  const cold = await planVersion('3.0.2', false, official.id)
  await pointPlan(cold.id)
  const job = await fx.payload.jobs.queue({
    task: 'generateVersionArtifact',
    input: { versionId: cold.id, kind: 'pdf' },
    queue: 'interactive',
    waitUntil: new Date(Date.now() + 300_000),
  })
  const pdf = docPath(unitId, 'lessonSequence', '?format=pdf')
  const db = drizzleOf(fx.payload)
  try {
    await db.execute(
      sql`UPDATE payload_jobs SET has_error = true, updated_at = now() WHERE id = ${job.id}`,
    )
    await expectFailedPreparation(pdf)
    await expectFailedPreparation(pdf)
    await expectPreparing(await read(docPath()))
    // Age the failure without waiting a minute, then let the existing export worker prepare it.
    await db.execute(
      sql`UPDATE payload_jobs SET updated_at = now() - interval '2 minutes' WHERE id = ${job.id}`,
    )
    await expectPreparing(await read(pdf))
    const file = await waitForFile(pdf)
    expect((await file.text()).slice(0, 5)).toBe('%PDF-')
    await (await waitForFile(docPath())).arrayBuffer()
  } finally {
    await fx.payload.delete({ collection: 'payload-jobs', id: job.id })
    await pointPlan(official.id)
  }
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

function forgedApproval() {
  return {
    curationApprovedAt: '2026-12-01T00:00:00.000Z',
    curationApprovedBy: fx.users.siteAdmin.id,
    curationDecision: 'Forged',
  }
}

const versionPost = (
  path: string,
  token?: string,
  data?: { approvedByCuration: boolean; decision?: string },
) =>
  fetch(url(path), {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `JWT ${token}` } : {}),
      ...(data ? { 'Content-Type': 'application/json' } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  })

it('records and revokes school approval for either Official version, including on the kept list', async () => {
  const local = await planVersion('3.0.13', false, official.id)
  const localDeck = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '3.0.14',
      author: fx.users.editor.id,
      sourceVersion: deckVersion.id,
      // The imported slides and other nested rows already own their Payload IDs.
      spec: stripIds(deckVersion.spec) as DeckVersion['spec'],
      ...forgedApproval(),
    },
  })
  const subjectAdmin = await login(fx.users.subjectAdmin.email, fx.password)
  const decision = '2026-12-27, decision 14'
  const set = { approvedByCuration: true, decision }
  const remove = { approvedByCuration: false }
  const key = withKey(await makeClassroomKey(admin))
  const cases = [
    {
      collection: 'lesson-bundle-versions',
      candidate: local,
      original: official,
      point: pointPlan,
    },
    { collection: 'deck-versions', candidate: localDeck, original: deckVersion, point: pointDeck },
  ] as const
  try {
    for (const { collection, candidate, original, point } of cases) {
      const base = `/api/${collection}/${candidate.id}`
      const approval = `${base}/curation-approval`
      const promote = `${base}/make-official`
      expect(candidate.curationApprovedAt).toBeFalsy()
      expect(candidate.curationApprovedBy).toBeFalsy()
      expect(candidate.curationDecision).toBeFalsy()
      for (const data of [set, remove]) {
        expect((await versionPost(approval, undefined, data)).status).toBe(401)
        for (const token of [teacher, editing, subjectAdmin]) {
          expect((await versionPost(approval, token, data)).status).toBe(403)
        }
        expect((await send('POST', approval, key, data)).status).toBe(403)
        const missing = `/api/${collection}/2147483647/curation-approval`
        expect((await versionPost(missing, admin, data)).status).toBe(404)
      }
      expect((await versionPost(approval, admin, set)).status).toBe(409)
      expect((await versionPost(promote, undefined, set)).status).toBe(401)
      for (const token of [teacher, editing, subjectAdmin]) {
        expect((await versionPost(promote, token, set)).status).toBe(403)
      }
      expect((await send('POST', promote, key, set)).status).toBe(403)
      const missingPromotion = `/api/${collection}/2147483647/make-official`
      expect((await versionPost(missingPromotion, admin, set)).status).toBe(404)
      const response = await versionPost(promote, subjectAdmin)
      expect(response.status, await response.clone().text()).toBe(200)

      const entry = async () => {
        const { unit, presentation } = await current()
        return collection === 'deck-versions' ? presentation : unit.lessonPlan
      }
      const unmarked = await entry()
      expect(unmarked).toMatchObject({
        version: candidate.semver,
        matchesAresRelease: false,
        approvedByCuration: false,
        aresRelease: null,
      })

      const add = await versionPost(approval, admin, set)
      expect(add.status, await add.clone().text()).toBe(200)
      expect(await entry()).toMatchObject({ tag: unmarked?.tag, approvedByCuration: true })
      const systemRead = () => fx.payload.findByID({ collection, id: candidate.id, depth: 0 })
      const marked = await systemRead()
      expect(marked.curationApprovedAt).toBeTruthy()
      expect(marked.curationApprovedBy).toBe(fx.users.siteAdmin.id)
      expect(marked.curationDecision).toBe(decision)
      const teacherRead = await read(`${base}?depth=1`)
      expect(teacherRead.status).toBe(200)
      expect(await teacherRead.json()).not.toHaveProperty('curationApprovedBy')

      // A trusted ordinary Payload update cannot remove or overwrite the mark either.
      await fx.payload.update({
        collection,
        id: candidate.id,
        data: { curationApprovedAt: null, curationApprovedBy: null, curationDecision: 'Forged' },
      })
      expect(await systemRead()).toMatchObject({
        curationApprovedAt: marked.curationApprovedAt,
        curationApprovedBy: fx.users.siteAdmin.id,
        curationDecision: decision,
      })

      const removed = await versionPost(approval, admin, remove)
      expect(removed.status, await removed.clone().text()).toBe(200)
      expect(await entry()).toMatchObject({ tag: unmarked?.tag, approvedByCuration: false })
      const cleared = await systemRead()
      expect(cleared.curationApprovedAt).toBeFalsy()
      expect(cleared.curationApprovedBy).toBeFalsy()
      expect(cleared.curationDecision).toBeFalsy()

      await point(original.id)
      const invalidDecision = await versionPost(promote, admin, {
        ...set,
        decision: 'a'.repeat(121),
      })
      expect(invalidDecision.status).toBe(400)
      expect((await entry())?.version).toBe(original.semver)
      const both = await versionPost(promote, admin, set)
      expect(both.status, await both.clone().text()).toBe(200)
      expect(await entry()).toMatchObject({ version: candidate.semver, approvedByCuration: true })

      // The ARES version cannot be promoted with this tick. Even though the pointer write came
      // first, the refused approval rolls back that write too.
      const refused = await versionPost(
        `/api/${collection}/${original.id}/make-official`,
        admin,
        set,
      )
      expect(refused.status).toBe(409)
      expect(await entry()).toMatchObject({ version: candidate.semver, approvedByCuration: true })

      const originalMark = await systemRead()
      const savedApproval = {
        curationApprovedAt: originalMark.curationApprovedAt,
        curationApprovedBy: fx.users.siteAdmin.id,
        curationDecision: decision,
      }
      const staleApproval = { approvedByCuration: true, decision: '' }
      const retry = await versionPost(approval, admin, staleApproval)
      expect(retry.status, await retry.clone().text()).toBe(200)
      expect(await systemRead()).toMatchObject(savedApproval)

      await point(original.id)
      const unmodified = await versionPost(promote, subjectAdmin)
      expect(unmodified.status, await unmodified.clone().text()).toBe(200)
      expect(await entry()).toMatchObject({ version: candidate.semver, approvedByCuration: true })
      expect(await systemRead()).toMatchObject(savedApproval)

      await point(original.id)
      const stalePromotion = await versionPost(promote, admin, staleApproval)
      expect(stalePromotion.status, await stalePromotion.clone().text()).toBe(200)
      expect(await systemRead()).toMatchObject(savedApproval)
      await point(original.id)
    }
  } finally {
    await pointPlan(official.id)
    await pointDeck(deckVersion.id)
    await removeClassroomKeys(fx.payload)
  }
})

it('restores approval with the same version and keeps it after its approver is deleted', async () => {
  const approver = await createUserVerified(fx.payload, {
    name: `${MARK}curation approver`,
    email: `${MARK}curation-approver@example.test`,
    password: fx.password,
    roles: ['siteAdmin'],
  })
  const token = await login(approver.email, fx.password)
  const local = await planVersion('3.0.15', false, official.id)
  const localDeck = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '3.0.16',
      author: fx.users.editor.id,
      sourceVersion: deckVersion.id,
      spec: stripIds(deckVersion.spec) as DeckVersion['spec'],
    },
  })
  const cases = [
    {
      collection: 'lesson-bundle-versions',
      candidate: local,
      original: official,
      point: pointPlan,
    },
    { collection: 'deck-versions', candidate: localDeck, original: deckVersion, point: pointDeck },
  ] as const
  try {
    for (const { collection, candidate, original, point } of cases) {
      const base = `/api/${collection}/${candidate.id}`
      const promoted = await versionPost(`${base}/make-official`, token, {
        approvedByCuration: true,
        decision: 'Committee decision 16',
      })
      expect(promoted.status, await promoted.clone().text()).toBe(200)
      const find = () => fx.payload.findByID({ collection, id: candidate.id, depth: 0 })
      const marked = await find()
      expect(marked.curationApprovedBy).toBe(approver.id)
      await point(original.id)

      const deleted = await fetch(url(base), {
        method: 'DELETE',
        headers: { Authorization: `JWT ${admin}` },
      })
      expect(deleted.status, await deleted.clone().text()).toBe(200)
      const held = await read('/api/recently-deleted', admin)
      expect(held.status).toBe(200)
      const entry = (await held.json()).items.find(
        (item: { kind: string; version: string }) =>
          item.kind === collection && item.version === candidate.semver,
      )
      expect(entry).toBeDefined()
      const restored = await versionPost(`/api/recently-deleted/${entry.id}/restore`, admin)
      expect(restored.status, await restored.clone().text()).toBe(200)
      expect(await find()).toMatchObject({
        curationApprovedAt: marked.curationApprovedAt,
        curationApprovedBy: approver.id,
        curationDecision: 'Committee decision 16',
      })
    }
    await deleteUserFixture(fx.payload, approver.id)
    for (const { collection, candidate, point } of cases) {
      const restored = await fx.payload.findByID({ collection, id: candidate.id, depth: 0 })
      expect(restored.curationApprovedAt).toBeTruthy()
      expect(restored.curationApprovedBy).toBeFalsy()
      await point(candidate.id)
    }
    const { unit, presentation } = await current()
    expect(unit.lessonPlan.approvedByCuration).toBe(true)
    expect(presentation?.approvedByCuration).toBe(true)
  } finally {
    await pointPlan(official.id)
    await pointDeck(deckVersion.id)
  }
})
