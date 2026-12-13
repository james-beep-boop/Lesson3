/**
 * Issue 653, in-process: which presentation prewarm jobs an upload or an Official change queues, and
 * which presentations the all-presentations ZIP leaves out for a caller who cannot read them.
 *
 * In-process on purpose. No job runner runs here (`getPayload` without `cron`), so every queued job
 * row stays and the counts are exact; over the wire the app's runner deletes finished jobs. And a
 * read rule can be narrowed for one test only by changing this process's collection config, which a
 * running app cannot be asked to do. MARK-tagged; requires a DB.
 */
import { createLocalReq, type Access, type Endpoint, type Payload, type Where } from 'payload'
import sharp from 'sharp'
import JSZip from 'jszip'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import planFixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import lessonNineSpec from '../../src/decks/vendor/fixtures/L9.spec.json'
import { deckImportFingerprint } from '../../src/decks/importFiles'
import { deckArtIds } from '../../src/decks/spec'
import { DECK_IMPORT_CONTENT } from '../../src/decks/versionIdentity'
import { storeDeckSpec } from '../../src/decks/storage'
import { downloadDeckEndpoint } from '../../src/endpoints/downloadDeck'
import {
  downloadPlanDecksEndpoint,
  preparePlanDecksEndpoint,
} from '../../src/endpoints/downloadPlanDecks'
import { uploadAresFilesEndpoint } from '../../src/endpoints/uploadAresFiles'
import { uploadDecksEndpoint } from '../../src/endpoints/uploadDecks'
import {
  shortFileName,
  type UploadChoices,
  type UploadReport,
} from '../../src/ingest/aresUpload/types'
import { rawToBundle } from '../../src/ingest/toBundle'
import { relId } from '../../src/lib/relId'
import type { DeckVersion } from '../../src/payload-types'
import {
  deckPrewarmsSince,
  lastJobId,
  MARK,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { deckUploadZip, pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const spec = pilotDeckSpec()
const ninthOnly = [...deckArtIds(lessonNineSpec)].filter((id) => !deckArtIds(spec).has(id))
const firstOnly = [...deckArtIds(spec)].filter((id) => !deckArtIds(lessonNineSpec).has(id))
const noChoices: UploadChoices = { destinations: {}, replace: [], replaceAll: false }

let fx: RoleFixture
let payload: Payload
let plan: number
let planVersion: number

const png = (background: string) =>
  sharp({ create: { width: 8, height: 8, channels: 3, background } })
    .png()
    .toBuffer()

/** Call an endpoint in this process as `role`. */
async function call(
  endpoint: Endpoint,
  role: RoleKey,
  { form, id, query }: { form?: FormData; id?: number; query?: Record<string, string> },
) {
  const user = { ...fx.users[role], collection: 'users' }
  const req = await createLocalReq({ user: user as never }, payload)
  Object.assign(req, {
    headers: new Headers(),
    formData: async () => form,
    routeParams: { id: String(id) },
    query: query ?? {},
  })
  return endpoint.handler(req)
}

async function uploadDecks(file: File) {
  const form = new FormData()
  form.set('lessonPlan', String(plan))
  form.set('file', file)
  const response = await call(uploadDecksEndpoint, 'subjectAdmin', { form })
  const result = (await response.json()) as { decks: { status: string }[] }
  expect(response.status, JSON.stringify(result)).toBe(200)
  return result.decks.map(({ status }) => status)
}

async function ares(source: File[] | UploadReport, action: string, confirmToken?: string) {
  const form = new FormData()
  form.set('action', action)
  form.set('choices', JSON.stringify(noChoices))
  if (Array.isArray(source)) {
    for (const file of source) form.append('files', file)
  } else {
    form.set('uploadId', source.uploadId!)
    form.set('checkToken', source.checkToken)
  }
  if (confirmToken) form.set('confirmToken', confirmToken)
  const response = await call(uploadAresFilesEndpoint, 'siteAdmin', { form })
  const result = await response.json()
  expect(response.status, JSON.stringify(result)).toBe(200)
  return result
}

async function importAres(files: File[]) {
  const report = (await ares(files, 'check')) as UploadReport
  const { confirmToken } = await ares(report, 'select')
  return (await ares(report, 'import', confirmToken)) as UploadReport
}

/** lesson number → its deck's Official version, for one plan. */
async function officialVersions(lessonPlan: number) {
  const { docs } = await payload.find({
    collection: 'decks',
    where: { lessonPlan: { equals: lessonPlan } },
    pagination: false,
    depth: 0,
  })
  return new Map(docs.map((deck) => [deck.lessonNumber, relId(deck.officialVersion)!]))
}

/** As if the job runner had run every queued presentation prewarm. */
async function runQueuedPrewarms() {
  await payload.delete({
    collection: 'payload-jobs',
    where: { taskSlug: { equals: 'prewarmDeckArtifacts' } },
    overrideAccess: true,
  })
}

/** Run `fn` while the caller's read access also hides one row of `collection`. */
async function hidden<T>(
  collection: 'lesson-bundle-versions' | 'deck-versions',
  id: number,
  fn: () => Promise<T>,
) {
  const access = payload.collections[collection].config.access
  const read = access.read as Access
  access.read = async (args) => {
    const allowed = await read(args)
    if (!allowed) return false
    const hide: Where = { id: { not_equals: id } }
    return allowed === true ? hide : { and: [allowed, hide] }
  }
  try {
    return await fn()
  } finally {
    access.read = read
  }
}

const prepare = (role: RoleKey, id: number) =>
  call(preparePlanDecksEndpoint, role, { id, query: { as: 'pptx' } })
const fetchZip = (role: RoleKey, id: number) =>
  call(downloadPlanDecksEndpoint, role, { id, query: { as: 'pptx' } })

/** Prepare (POST), then download (GET): the ZIP and whether the prepare found it cached. */
async function download(role: RoleKey, id: number) {
  const prepared = await prepare(role, id)
  expect(prepared.status, prepared.ok ? undefined : await prepared.text()).toBe(200)
  return { cache: prepared.headers.get('x-artifact-cache'), response: await fetchZip(role, id) }
}

/** Neither step finds the ZIP for this caller. */
async function notFound(role: RoleKey, id: number) {
  await expect(prepare(role, id)).rejects.toMatchObject({ status: 404 })
  await expect(fetchZip(role, id)).rejects.toMatchObject({ status: 404 })
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  payload = fx.payload
  // With ARES IDs: the builder refuses lesson data without them (issue 712).
  const bundle = rawToBundle(withAresIds(planFixture)) as { meta: Record<string, unknown> }
  plan = (
    await payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}All presentations`, subjectGrade: fx.subjectGrade.id },
    })
  ).id
  planVersion = (
    await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...bundle,
        meta: { ...bundle.meta, substrand_id: '98.41' },
        title: `${MARK}All presentations v1.0.0`,
        lessonPlan: plan,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.0',
      } as never,
    })
  ).id
  await payload.update({
    collection: 'lesson-plans',
    id: plan,
    data: { officialVersion: planVersion },
  })
  expect(ninthOnly.length).toBeGreaterThanOrEqual(2)
  expect(firstOnly.length).toBeGreaterThanOrEqual(1)
}, 60_000)

beforeEach(runQueuedPrewarms)

afterAll(async () => {
  if (!fx) return
  await runQueuedPrewarms()
  await payload.delete({
    collection: 'supporting-files',
    where: { kind: { equals: 'deck-art' }, lessonPlan: { equals: plan } },
  })
  await fx.teardown()
})

it('deck import: one prewarm per new Official presentation, none for the same upload, one for a new picture', async () => {
  const both = { 1: spec, 9: lessonNineSpec }
  // Every picture changed so far. Each upload sends them all again: a picture left out would go
  // back to the default one, which is itself a new picture for the lesson that names it.
  const pictures: Record<string, Buffer> = {}
  const uploadPicture = async (artId: string, colour: string) => {
    pictures[artId] = await png(colour)
    return uploadDecks(await deckUploadZip(both, pictures))
  }
  let before = await lastJobId(payload)
  expect(await uploadDecks(await deckUploadZip(both))).toEqual(['imported', 'imported'])
  const official = await officialVersions(plan)
  expect(await deckPrewarmsSince(payload, before)).toEqual(
    [official.get(1)!, official.get(9)!].sort((a, b) => a - b),
  )

  await runQueuedPrewarms()
  before = await lastJobId(payload)
  expect(await uploadDecks(await deckUploadZip(both))).toEqual(['already here', 'already here'])
  expect(await deckPrewarmsSince(payload, before)).toEqual([])

  // Only a picture changes, so only the lesson using it renders differently. Two pictures of
  // Lesson 9 change in turn: each queues Lesson 9's Official version.
  for (const [index, artId] of ninthOnly.slice(0, 2).entries()) {
    await runQueuedPrewarms()
    before = await lastJobId(payload)
    expect(await uploadPicture(artId, index ? '#1565c0' : '#2e7d32')).toEqual([
      'already here',
      'already here',
    ])
    expect(await deckPrewarmsSince(payload, before)).toEqual([official.get(9)])
  }

  // A version whose job is still waiting is not queued twice.
  before = await lastJobId(payload)
  await uploadPicture(ninthOnly[0]!, '#c62828')
  expect(await deckPrewarmsSince(payload, before)).toEqual([])

  // Lesson 9's Official becomes a saved version that shows another picture in place of the first
  // one. A new copy of the picture it no longer names queues nothing; a new copy of one it still
  // names queues it; a new copy of a picture only Lesson 1 names queues only Lesson 1.
  const [dropped, kept] = ninthOnly as [string, string]
  const swapped = structuredClone(lessonNineSpec) as unknown as {
    hero: { art_id: string }
    slides: { blocks: { type: string; items: string[] }[] }[]
  }
  if (swapped.hero.art_id === dropped) swapped.hero.art_id = kept
  for (const block of swapped.slides.flatMap((slide) => slide.blocks)) {
    if (block.type === 'illustration' && block.items[0] === dropped) block.items[0] = kept
  }
  expect(deckArtIds(swapped as never).has(dropped)).toBe(false)
  const ninth = (
    await payload.find({
      collection: 'decks',
      where: { lessonPlan: { equals: plan }, lessonNumber: { equals: 9 } },
      depth: 0,
    })
  ).docs[0]!
  const saved = await payload.create({
    collection: 'deck-versions',
    data: {
      deck: ninth.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.1',
      sourceVersion: official.get(9)!,
      spec: storeDeckSpec(swapped) as DeckVersion['spec'],
    },
    depth: 0,
  })
  const pointTo = (id: number) =>
    payload.update({ collection: 'decks', id: ninth.id, data: { officialVersion: id } })
  await pointTo(saved.id)
  try {
    for (const [artId, colour, expected] of [
      [dropped, '#6a1b9a', []],
      [kept, '#ef6c00', [saved.id]],
      [firstOnly[0]!, '#00838f', [official.get(1)!]], // only Lesson 1 names it
    ] as const) {
      await runQueuedPrewarms()
      before = await lastJobId(payload)
      expect(await uploadPicture(artId, colour)).toEqual(['already here', 'already here'])
      expect(await deckPrewarmsSince(payload, before), artId).toEqual(expected)
    }
  } finally {
    await pointTo(official.get(9)!)
  }
}, 180_000)

it('queues the new Official when an administrator moves the pointer outside the endpoints', async () => {
  const official = await officialVersions(plan)
  const deck = (
    await payload.find({
      collection: 'decks',
      where: { lessonPlan: { equals: plan }, lessonNumber: { equals: 1 } },
      depth: 0,
    })
  ).docs[0]!
  const saved = await payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.1',
      sourceVersion: official.get(1)!,
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
    },
    depth: 0,
  })
  const move = (to: number, role?: RoleKey) =>
    payload.update({
      collection: 'decks',
      id: deck.id,
      data: { officialVersion: to },
      ...(role ? { user: { ...fx.users[role], collection: 'users' } as never } : {}),
      overrideAccess: !role,
    })

  let before = await lastJobId(payload)
  await move(saved.id, 'siteAdmin')
  expect(await deckPrewarmsSince(payload, before)).toEqual([saved.id])

  // Unchanged pointer: nothing. A system write without a user (fixtures, migrations): nothing.
  await runQueuedPrewarms()
  before = await lastJobId(payload)
  await move(saved.id, 'siteAdmin')
  await move(official.get(1)!)
  expect(await deckPrewarmsSince(payload, before)).toEqual([])

  // The Subject Administrator of this subject and grade can move it too.
  await move(saved.id, 'subjectAdmin')
  expect(await deckPrewarmsSince(payload, before)).toEqual([saved.id])
  await move(official.get(1)!)
}, 60_000)

it('does not treat a deleted waiting import as current or publish its pictures on retry', async () => {
  const deck = (
    await payload.find({
      collection: 'decks',
      where: { and: [{ lessonPlan: { equals: plan } }, { lessonNumber: { equals: 1 } }] },
      limit: 1,
      depth: 0,
    })
  ).docs[0]!
  const officialId = relId(deck.officialVersion)!
  // Match by ARES ID: other files' plans share this plan's lesson titles, and a presentation whose
  // titles fit more than one plan waits for a choice instead of offering Replace.
  const stored = await payload.findByID({
    collection: 'lesson-bundle-versions',
    id: planVersion,
    depth: 0,
  })
  const revised = {
    ...structuredClone(spec),
    unitId: stored.meta?.unitId,
    lessonId: stored.lessons?.[0]?.lessonId,
  }
  expect(revised.lessonId).toMatch(/^ARES-L-/)
  revised.glance.big_ideas = ['A revised idea for the same lesson.']
  const importSpec = {
    raw: revised,
    title: revised.lesson_title_short as string,
    lessonNumber: 1,
    artIds: deckArtIds(revised),
  }
  const fingerprint = deckImportFingerprint(importSpec)
  const waiting = await payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '2.0.0',
      sourceVersion: officialId,
      spec: storeDeckSpec(revised) as DeckVersion['spec'],
    },
    context: { [DECK_IMPORT_CONTENT]: { raw: revised } },
  })
  await payload.update({
    collection: 'decks',
    id: deck.id,
    data: { importFingerprint: fingerprint },
  })
  await payload.delete({ collection: 'deck-versions', id: waiting.id })

  const artId = [...importSpec.artIds][0]!
  const archive = await deckUploadZip({ 1: revised }, { [artId]: await png('#c62828') })
  const report = (await ares([archive], 'check')) as UploadReport
  const row = report.rows.find(({ kind }) => kind === 'lesson-deck')
  expect(row?.status, JSON.stringify(row)).toBe('replace')

  const pictureRows = async () =>
    (
      await payload.find({
        collection: 'supporting-files',
        where: {
          and: [
            { lessonPlan: { equals: plan } },
            { lessonNumber: { equals: 1 } },
            { kind: { equals: 'deck-art' } },
            { title: { equals: artId } },
          ],
        },
        select: {},
        pagination: false,
        depth: 0,
      })
    ).docs.map(({ id }) => id)
  const picturesBefore = await pictureRows()

  const form = new FormData()
  form.set('lessonPlan', String(plan))
  form.set('file', archive)
  // Called in-process, the endpoint throws the APIError its HTTP route sends as the refusal.
  await expect(call(uploadDecksEndpoint, 'subjectAdmin', { form })).rejects.toMatchObject({
    status: 403,
    message: expect.stringContaining('Only a Site administrator can replace'),
  })
  expect(await pictureRows()).toEqual(picturesBefore)
}, 60_000)

it('Upload lesson plans, presentations and documents: one prewarm per new Official presentation, none for the same files, one for a new picture', async () => {
  // Lesson titles of this test's own: the plan in `beforeAll` and plans from other files share the
  // fixture's, and a presentation whose titles match more than one plan waits for a choice.
  const tag = `${MARK}ARES prewarm`
  const titles = lessonNineSpec.unit_map_titles.map((title) => `${tag} ${title}`)
  const ninth = {
    ...lessonNineSpec,
    unit_map_titles: titles,
    lesson_title_short: `${tag} ${lessonNineSpec.lesson_title_short}`,
  }
  expect(titles).toContain(ninth.lesson_title_short)
  expect(titles).toHaveLength(planFixture.LESSONS.length)
  const lessonPlan = {
    ...planFixture,
    LESSONS: planFixture.LESSONS.map((lesson, index) => ({ ...lesson, title: titles[index]! })),
    META: {
      ...planFixture.META,
      subject: fx.subject.name,
      grade: fx.subjectGrade.grade,
      substrand_id: '98.42',
      filePrefix: `${MARK}ARES_98_42`,
      titleDoc: `${MARK}ARES prewarm`,
    },
  }
  const [first, second] = ninthOnly as [string, string]
  const release = async (pictures: string[]) => {
    const zip = new JSZip()
      .file('plan.json', JSON.stringify(lessonPlan))
      .file('L9.spec.json', JSON.stringify(ninth))
    for (const artId of pictures) zip.file(`pictures/${artId}.png`, await png('#777777'))
    return [new File([await zip.generateAsync({ type: 'arraybuffer' })], 'release.zip')]
  }
  const files = await release([first])

  let before = await lastJobId(payload)
  const done = await importAres(files)
  expect(done.imported, JSON.stringify(done.rows)).toHaveLength(3)
  const { docs } = await payload.find({
    collection: 'lesson-plans',
    where: { subjectGrade: { equals: fx.subjectGrade.id }, id: { not_in: [plan, fx.plan.id] } },
    depth: 0,
  })
  expect(docs).toHaveLength(1)
  const official = await officialVersions(docs[0]!.id)
  expect(await deckPrewarmsSince(payload, before)).toEqual([official.get(9)])

  await runQueuedPrewarms()
  before = await lastJobId(payload)
  expect((await importAres(files)).imported).toEqual([])
  expect(await deckPrewarmsSince(payload, before)).toEqual([])

  // The presentation is unchanged; a picture it names arrives for the first time.
  const added = await importAres(await release([first, second]))
  expect(added.imported).toHaveLength(1)
  expect(await deckPrewarmsSince(payload, before)).toEqual([official.get(9)])
}, 120_000)

it('the ZIP leaves out what the caller cannot read, even after a full ZIP is cached', async () => {
  const official = await officialVersions(plan)
  const names = (lessons: number[]) =>
    lessons.map((n) => `Biology_Cell_Structure_L${n}_Slides.pptx`)
  const entries = async (
    { cache, response }: Awaited<ReturnType<typeof download>>,
    expected: string,
  ) => {
    expect(response.status, response.ok ? undefined : await response.text()).toBe(200)
    expect(cache).toBe(expected)
    return Object.keys((await JSZip.loadAsync(await response.arrayBuffer())).files)
  }

  // A caller who can read everything prepares and caches the whole ZIP.
  expect(await entries(await download('teacher', planVersion), 'MISS')).toEqual(names([1, 9]))
  expect(await entries(await download('teacher', planVersion), 'HIT')).toEqual(names([1, 9]))

  // Lesson 9's Official presentation is hidden from the caller: it is left out, and the cached
  // ZIP that holds it is not served.
  await hidden('deck-versions', official.get(9)!, async () => {
    expect(await entries(await download('teacher', planVersion), 'MISS')).toEqual(names([1]))
  })
  // Both hidden: nothing to download.
  await hidden('deck-versions', official.get(1)!, () =>
    hidden('deck-versions', official.get(9)!, async () => {
      await notFound('teacher', planVersion)
    }),
  )
  // The plan version itself is hidden: not found, cached ZIP or not.
  await hidden('lesson-bundle-versions', planVersion, async () => {
    await notFound('teacher', planVersion)
  })
  // Restored: the cached ZIP again.
  expect(await entries(await download('teacher', planVersion), 'HIT')).toEqual(names([1, 9]))
}, 120_000)

it.each([
  { copies: 'identical', same: true, substrands: ['98.43', '98.44'] },
  { copies: 'different', same: false, substrands: ['98.45', '98.46'] },
])(
  'uploads a picture from two sub-strands with $copies copies',
  async ({ same, substrands }) => {
    const artId = 'shared_pic'
    const picture = await png('#2e7d32')
    const secondPicture = same ? picture : await png('#1565c0')
    const zip = new JSZip()
    const title = (id: string) => `${MARK}Shared picture ${id}`
    for (const [index, id] of substrands.entries()) {
      const folder = `SS${id}`
      const lessonPlan = withAresIds({
        ...planFixture,
        META: {
          ...planFixture.META,
          subject: fx.subject.name,
          grade: fx.subjectGrade.grade,
          substrand_id: id,
          substrand_name: title(id),
          filePrefix: `${MARK}Shared_picture_${id}`,
          titleDoc: title(id),
        },
        FINAL_EXPLANATION: null,
      })
      const presentation = {
        ...spec,
        unitId: lessonPlan.META.unitId,
        lessonId: lessonPlan.LESSONS[0]!.lessonId,
        hero: { ...spec.hero, art_id: artId },
        slides: spec.slides.map((slide) => ({
          ...slide,
          blocks: slide.blocks.map((block) =>
            block.type === 'illustration' ? { ...block, items: [artId] } : block,
          ),
        })),
      }
      zip.file(`${folder}/plan.json`, JSON.stringify(lessonPlan))
      zip.file(`${folder}/L1.spec.json`, JSON.stringify(presentation))
      zip.file(`${folder}/art/${artId}.png`, index ? secondPicture : picture)
    }
    const files = [new File([await zip.generateAsync({ type: 'arraybuffer' })], 'shared.zip')]
    const report = await importAres(files)
    const pictureRows = report.rows.filter(({ kind }) => kind === 'deck-art')
    expect(pictureRows).toHaveLength(2)
    const [first, second] = pictureRows
    if (same) {
      expect(first).toMatchObject({ status: 'new', file: 'shared.zip/SS98.43/art/shared_pic.png' })
      expect(first!.sentence).toMatch(/^Picture used in /)
      for (const id of substrands) expect(first!.sentence).toContain(`${title(id)}, Lesson 1`)
      expect(second).toMatchObject({
        status: 'info',
        sentence: `Same picture as ${shortFileName(first!.file)}; uploaded once.`,
      })
    } else {
      for (const row of pictureRows)
        expect(row).toMatchObject({
          status: 'check',
          detail: 'Two different pictures are both called shared_pic. Keep one and upload again.',
        })
    }
    expect(pictureRows.filter(({ id }) => report.imported?.includes(id))).toEqual(
      same ? [first] : [],
    )

    const { docs: plans } = await payload.find({
      collection: 'lesson-plans',
      where: { title: { in: substrands.map(title) } },
      depth: 0,
    })
    const lessonPlan = { in: plans.map(({ id }) => id) }
    const { docs: decks } = await payload.find({
      collection: 'decks',
      where: { lessonPlan },
      depth: 0,
    })
    expect(plans).toHaveLength(2)
    expect(decks.map((deck) => relId(deck.lessonPlan)).sort()).toEqual(lessonPlan.in.sort())
    const { totalDocs } = await payload.count({
      collection: 'supporting-files',
      where: { lessonPlan, kind: { equals: 'deck-art' } },
    })
    expect(totalDocs).toBe(same ? 2 : 0)
    if (same) {
      for (const deck of decks) {
        const response = await call(downloadDeckEndpoint, 'teacher', { id: deck.id })
        expect(response.status).toBe(200)
        const pptx = await JSZip.loadAsync(await response.arrayBuffer())
        const images = await Promise.all(
          pptx.file(/^ppt\/media\/.*\.png$/).map((image) => image.async('nodebuffer')),
        )
        expect(images).toContainEqual(picture)
      }
      expect((await importAres(files)).imported).toEqual([])
    }
  },
  120_000,
)
