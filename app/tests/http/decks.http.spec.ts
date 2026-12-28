import { readFile } from 'node:fs/promises'
import { sql } from '@payloadcms/db-postgres'
import JSZip from 'jszip'
import { PDFArray, PDFDocument, PDFStream, type PDFPage } from 'pdf-lib'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it } from 'vitest'

import {
  aresUploadForm,
  aresUploadRequest,
  checkDeckUpload,
  fixtureDeck,
  importCheckedUpload,
  importDeckFixture,
  uploadResponse,
} from '../helpers/aresUpload'
import type { UploadReport } from '../../src/ingest/aresUpload/types'
import { deckLinkChangeMessage } from '../../src/decks/linkCheck'
import { deckArtIds } from '../../src/decks/spec'
import {
  readDeckAids,
  readDeckAidsFile,
  readDeckSpec,
  storeDeckSpec,
} from '../../src/decks/storage'
import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import manifest from '../../src/decks/vendor/fixtures/L1.manifest.json'
import lessonNineSpec from '../../src/decks/vendor/fixtures/L9.spec.json'
import { createLocalReq } from 'payload'
import { listOwnCaptures } from '../../src/lib/editRecovery/kernel'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { Deck, DeckVersion, SupportingFile } from '../../src/payload-types'
import {
  createUserVerified,
  createVersionFixture,
  minimalBundleContent,
  MARK,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import {
  MAIN,
  makeClassroomKey,
  removeClassroomKeys,
  send,
  withKey,
} from '../helpers/classroomKeyWire'
import { login } from '../helpers/httpWire'
import { drizzleOf } from '../helpers/db'
import { drawnHandout } from '../helpers/drawnHandout'
import { libreOfficePdfText } from '../helpers/libreOfficePdfText'
import { deckUploadZip, pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2Release, withAresIds } from '../helpers/pilotV2Fixture'

const spec = pilotDeckSpec()

const base = process.env.E2E_BASE_URL ?? 'http://app:3000'
const missing = 2_147_483_647
const roles: RoleKey[] = ['siteAdmin', 'subjectAdmin', 'editor', 'teacher']
type DeckRole = RoleKey | 'otherGrade'
const tokens: Partial<Record<DeckRole, string>> = {}
const aids = {
  aids: [
    {
      kind: 'reference_sheet',
      title: 'Cell structures',
      slide: spec.slides[0]!.title,
      intro: '  Compare **shape** & <size>.\nUse the table below.  ',
      sections: [
        {
          heading: 'Cell parts',
          table: [
            ['Part', 'Function'],
            ['Membrane', ''],
          ],
          lines: 0,
        },
        { cards: ['Nucleus', 'Membrane'] },
      ],
      answers: ['Controls what enters or leaves the cell.'],
    },
  ],
}
const specFile = new File([JSON.stringify(spec)], 'L1.spec.json')
const aidsFile = (content: unknown = aids) => new File([JSON.stringify(content)], 'L1.aids.json')
let fx: RoleFixture
let otherPlan: number
let pilot: File

function wire(path: string, role?: DeckRole, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (role) headers.set('Authorization', `JWT ${tokens[role]}`)
  return fetch(`${base}/api/${path}`, { ...init, headers })
}

const sendUpload = (role: RoleKey) =>
  aresUploadRequest(base, { Authorization: `JWT ${tokens[role]}` })

function upload(role: RoleKey, files: File | File[] = pilot, plan = fx.plan.id, replace = false) {
  return importDeckFixture(
    sendUpload(role),
    Array.isArray(files) ? files : [files],
    plan,
    replace ? { replaceAll: true, ...(role === 'siteAdmin' && { planUpdate: 'replace' }) } : {},
    fx.password,
  )
}

function deckRow(report: UploadReport) {
  const row = report.rows.find(({ kind }) => kind === 'lesson-deck')
  expect(row, JSON.stringify(report.rows)).toBeDefined()
  return row!
}

async function seedRealDeck(file: File, plan: number, lesson: number) {
  const report = await upload('subjectAdmin', file, plan)
  const row = deckRow(report)
  expect(row.status).toBe('new')
  expect(report.imported).toContain(row.id)
  return fixtureDeck(fx.payload, plan, lesson)
}

type Token = { generation: number; revision: number }

function save(id: number, role?: RoleKey, candidate: unknown = {}, token?: Token) {
  const body = new FormData()
  body.set('data', JSON.stringify(candidate))
  if (token) {
    body.set('recoveryGeneration', String(token.generation))
    body.set('recoveryExpectedRevision', String(token.revision))
  }
  return wire(`deck-versions/${id}/save-as-new`, role, { method: 'POST', body })
}

function promote(id: number, role?: RoleKey) {
  return wire(`deck-versions/${id}/make-official`, role, { method: 'POST' })
}

async function body<T>(response: Response, status = 200): Promise<T> {
  const result = await response.json()
  expect(response.status, JSON.stringify(result)).toBe(status)
  return result as T
}

async function version(id: number, role: RoleKey = 'teacher') {
  return body<DeckVersion>(await wire(`deck-versions/${id}?depth=0`, role))
}

async function storedVersion(id: number) {
  return fx.payload.findByID({
    collection: 'deck-versions',
    id,
    depth: 0,
    showHiddenFields: true,
  })
}

async function importedAids(id: number) {
  const deck = await body<Deck>(await wire(`decks/${id}?depth=0`, 'siteAdmin'))
  return readDeckAids((await storedVersion(Number(deck.officialVersion))).aids)
}

function pageContents(page: PDFPage) {
  const contents = page.node.Contents()
  if (!contents) throw new Error('Expected a slide with PDF page content.')
  const streams =
    contents instanceof PDFArray
      ? contents.asArray().map((ref) => page.doc.context.lookup(ref, PDFStream))
      : [contents]
  return streams.map((stream) => Buffer.from(stream.getContents()))
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  const otherGrade = await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 11 },
  })
  otherPlan = (
    await fx.payload.create({
      collection: 'lesson-plans',
      data: { subjectGrade: otherGrade.id, title: `${MARK}Outside assigned grade` },
    })
  ).id
  const otherVersion = await createVersionFixture(fx.payload, {
    planId: otherPlan,
    subjectGradeId: otherGrade.id,
    semver: '1.0.0',
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: otherPlan,
    data: { officialVersion: otherVersion.id },
  })
  for (const role of roles) {
    const login = await body<{ token: string }>(
      await wire('users/login', undefined, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: fx.users[role].email, password: fx.password }),
      }),
    )
    tokens[role] = login.token
  }
  const outside = await createUserVerified(fx.payload, {
    email: `${MARK.toLowerCase()}outside@example.test`,
    name: `${MARK}Teacher outside this grade`,
    password: fx.password,
    assignments: [{ subjectGrade: otherGrade.id, role: 'editor' }],
  })
  tokens.otherGrade = await login(outside.email, fx.password)
  const zip = new JSZip()
  zip.file('specs/Biology/1.1/L1.aids.json', JSON.stringify(aids))
  zip.file('specs/Biology/1.1/L1.spec.json', JSON.stringify(spec))
  zip.file('__MACOSX/specs/Biology/1.1/._L1.spec.json', 'Finder metadata')
  zip.file('specs/Biology/1.1/._L1.spec.json', 'Finder metadata')
  zip.file(`__MACOSX/art/final/${spec.hero.art_id}.png`, 'Finder metadata')
  zip.file(
    `art/final/${spec.hero.art_id}.png`,
    await readFile(new URL('../../src/decks/vendor/data/logos/Seavuria_Logo.png', import.meta.url)),
  )
  zip.file('ignored.js', 'throw new Error("This file must never run")')
  pilot = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'pilot.zip')
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

it('redirects the former deck upload page to the combined upload', async () => {
  const response = await fetch(`${base}/decks/import`, { redirect: 'manual' })
  expect(response.status).toBe(307)
  expect(response.headers.get('location')).toBe('/ares-upload')
})

it('imports Lesson 9 and saves changes to its big idea and stop topic', async () => {
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Lesson 9 slides`, subjectGrade: fx.subjectGrade.id },
  })
  const planVersion = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...rawToBundle(pilotBundle),
      title: `${MARK}Lesson 9 slides v1.0.0`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: planVersion.id },
  })

  const file = new File(
    [
      JSON.stringify({
        ...lessonNineSpec,
        unitId: 'ARES-U-DK702100',
        lessonId: 'ARES-L-DK702109',
      }),
    ],
    'L9.spec.json',
  )
  const seeded = await seedRealDeck(file, plan.id, 9)
  const deck = await body<Deck>(await wire(`decks/${seeded.id}?depth=0`, 'editor'))
  const official = await version(Number(deck.officialVersion), 'editor')
  const stopIndex = lessonNineSpec.slides.findIndex((slide) => slide.check_for_understanding)
  expect(official.spec?.glance?.big_ideas?.map(({ value }) => value)).toEqual(
    lessonNineSpec.glance.big_ideas,
  )
  expect(official.spec?.slides?.[stopIndex]?.cfu_about).toBe(
    lessonNineSpec.slides[stopIndex]!.cfu_about,
  )

  const revisedIdea = 'The shape of each plant cell helps it do its job.'
  const revisedTopic = 'how plant cell shapes help the cells do their jobs'
  official.spec!.glance!.big_ideas![0]!.value = revisedIdea
  official.spec!.slides![stopIndex]!.cfu_about = revisedTopic
  const saved = await body<{ id: number }>(await save(official.id, 'editor', official))
  const revised = await version(saved.id, 'editor')
  expect(revised.semver).toBe('1.0.1')
  expect(revised.spec?.glance?.big_ideas?.map(({ value }) => value)).toEqual([revisedIdea])
  expect(revised.spec?.slides?.[stopIndex]?.cfu_about).toBe(revisedTopic)
}, 60_000)

it('imports a spec on its own or with a separate aids file and reports unmatched slide titles', async () => {
  const report = await upload('siteAdmin', specFile, otherPlan)
  expect(deckRow(report)).toMatchObject({ status: 'new', warnings: [] })
  expect(report.imported).toEqual([deckRow(report).id])
  const { id } = await fixtureDeck(fx.payload, otherPlan, 1)
  expect(await importedAids(id)).toEqual({ aids: [] })
  // Without handouts the download holds the teacher notes only (issue 1315).
  const aidsUrl = `decks/${id}/download?as=aids`
  const expectNotesOnly = async () => {
    expect((await wire(aidsUrl)).status).toBe(401)
    expect((await wire(`${aidsUrl}&deckVersion=${missing}`, 'teacher')).status).toBe(404)
    const notes = await wire(aidsUrl, 'teacher')
    expect(notes.status, notes.ok ? undefined : await notes.text()).toBe(200)
    const zip = await JSZip.loadAsync(await notes.arrayBuffer())
    expect(Object.keys(zip.files)).toEqual(['Lesson1_TeacherNotes.docx'])
  }
  await expectNotesOnly()

  const noHandouts = { aids: [], no_aid_reason: 'Students write in their books.' }
  const emptyFiles = [specFile, aidsFile(noHandouts)]
  // Every teacher may download the notes. Only an administrator may replace the file behind them.
  expect((await sendUpload('teacher')(aresUploadForm('check', emptyFiles))).status).toBe(403)
  const emptied = await upload('siteAdmin', emptyFiles, otherPlan, true)
  expect(emptied.imported).toContain(deckRow(emptied).id)
  const { officialVersion } = await fixtureDeck(fx.payload, otherPlan, 1)
  expect(readDeckAidsFile(await storedVersion(Number(officialVersion)))).toEqual(noHandouts)
  await expectNotesOnly()

  const mismatch = structuredClone(aids)
  mismatch.aids[0]!.slide = 'Unmatched slide'
  const files = [aidsFile(mismatch), specFile]
  const added = await upload('siteAdmin', files, otherPlan, true)
  expect(deckRow(added).status).toBe('replace')
  expect(added.imported).toContain(deckRow(added).id)
  const warnings = [
    expect.stringContaining('"Unmatched slide" is not a slide title in the presentation file'),
  ]
  expect(added.rows.find(({ kind }) => kind === 'teacher-aids')?.warnings).toEqual(warnings)
  expect(await importedAids(id)).toEqual(mismatch)

  const repeated = await upload('siteAdmin', files, otherPlan)
  expect(deckRow(repeated).status).toBe('unchanged')
  expect(repeated.imported).toEqual([])
  expect(repeated.rows.find(({ kind }) => kind === 'teacher-aids')?.warnings).toEqual(warnings)
  const { response, choices } = await checkDeckUpload(
    sendUpload('siteAdmin'),
    [specFile, aidsFile()],
    otherPlan,
    { replaceAll: undefined },
  )
  const pending = await uploadResponse<UploadReport>(response)
  expect(deckRow(pending).status).toBe('replace')
  expect((await importCheckedUpload(sendUpload('siteAdmin'), pending, choices)).status).toBe(400)
})

it('serves the Classroom Manager notes for a presentation without handouts only from the school server (issue 1315)', async () => {
  const release = pilotV2Release()
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: {
      title: `${MARK}Classroom notes only`,
      subjectGrade: fx.subjectGrade.id,
      aresUnitId: release.plan.META.unitId,
      aresLessons: release.plan.LESSONS.map(({ lessonId }) => ({ lessonId })),
    },
  })
  const planVersion = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...rawToBundle(release.plan),
      title: `${MARK}Classroom notes only v1.0.0`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: planVersion.id },
  })

  // First without a handout file, then with an empty handout list: neither has handouts. Each upload
  // carries the spec's pictures, which the renderer needs to make the notes.
  const { spec } = release[1]
  const specZip = await deckUploadZip({ 1: spec }, {}, 'L01.zip')
  await seedRealDeck(specZip, plan.id, 1)
  const noHandouts = { aids: [], no_aid_reason: 'Students write in their books.' }
  const zip = await JSZip.loadAsync(await specZip.arrayBuffer())
  zip.file('L1.aids.json', JSON.stringify(noHandouts))
  const emptyZip = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'L01.zip')
  const path = `/api/v1/classroom/lessons/${release.plan.LESSONS[0]!.lessonId}/aids`
  const admin = await login(fx.users.siteAdmin.email, fx.password)
  const key = withKey(await makeClassroomKey(admin))
  // The school server answers once the notes are ready; the public port refuses the school key.
  const expectSchoolServerOnly = async () => {
    await expect
      .poll(async () => (await send('GET', path, key)).status, { timeout: 120_000, interval: 5000 })
      .toBe(200)
    const publicPort = await send('GET', path, key, undefined, MAIN)
    expect(publicPort.status, publicPort.text).toBe(403)
    expect(JSON.parse(publicPort.text)).toEqual({ error: 'not_from_server' })
  }
  try {
    await expectSchoolServerOnly()
    const emptied = await upload('siteAdmin', [emptyZip], plan.id, true)
    expect(emptied.imported).toContain(deckRow(emptied).id)
    await expectSchoolServerOnly()
  } finally {
    await removeClassroomKeys(fx.payload)
  }
})

it('round-trips ARES drawings across uploads, a slide edit and an Official version change', async () => {
  const files = (handout: unknown) => [specFile, aidsFile(handout)]
  const imported = await upload('siteAdmin', files(drawnHandout), otherPlan, true)
  expect(imported.imported).toContain(deckRow(imported).id)
  const deckId = (await fixtureDeck(fx.payload, otherPlan, 1)).id
  const deck = await body<Deck>(await wire(`decks/${deckId}?depth=0`, 'siteAdmin'))
  const official = Number(deck.officialVersion)
  expect(JSON.stringify(readDeckAidsFile(await storedVersion(official)))).toBe(
    JSON.stringify(drawnHandout),
  )

  const repeated = await upload('siteAdmin', files(drawnHandout), otherPlan)
  expect(deckRow(repeated).status).toBe('unchanged')
  expect(repeated.imported).toEqual([])

  const changedCaption = structuredClone(drawnHandout)
  changedCaption.aids[0]!.sections[0]!.after_figure = 'Write a label under the drawing.'
  const changedFigure = structuredClone(drawnHandout)
  const section = changedFigure.aids[0]!.sections[0]!
  section.figure = { ...section.figure, shapes: [{ ...section.figure.shapes[0]!, line: '223344' }] }
  for (const change of [changedCaption, changedFigure]) {
    const checked = await checkDeckUpload(sendUpload('siteAdmin'), files(change), otherPlan, {})
    expect(deckRow(await uploadResponse<UploadReport>(checked.response)).status).toBe('replace')
  }

  const edited = await version(official, 'siteAdmin')
  expect(edited.aids).toBeUndefined()
  expect(edited.aidsLayout).toBeUndefined()
  edited.aids = []
  edited.aidsLayout = '{}'
  edited.spec!.slides![0]!.title += ' today'
  const { id: saved } = await body<{ id: number }>(await save(official, 'siteAdmin', edited))
  expect((await version(saved, 'siteAdmin')).spec!.slides![0]!.title).toBe(
    edited.spec!.slides![0]!.title,
  )
  expect(JSON.stringify(readDeckAidsFile(await storedVersion(saved)))).toBe(
    JSON.stringify(drawnHandout),
  )
  await body(await promote(saved, 'siteAdmin'))
  await body(await promote(official, 'siteAdmin'))
  for (const id of [official, saved]) {
    expect(JSON.stringify(readDeckAidsFile(await storedVersion(id)))).toBe(
      JSON.stringify(drawnHandout),
    )
  }

  const download = (role?: RoleKey) => wire(`decks/${deckId}/download?as=aids`, role)
  expect((await download()).status).toBe(401)
  expect(
    (await wire(`decks/${deckId}/download?as=aids&deckVersion=${saved}`, 'teacher')).status,
  ).toBe(404)
  const result = await download('teacher')
  expect(result.status).toBe(200)
  const zip = await JSZip.loadAsync(await result.arrayBuffer())
  const docx = await JSZip.loadAsync(
    await zip.file('Lesson1_01_reference_sheet_Look_at_the_model.docx')!.async('nodebuffer'),
  )
  const xml = await docx.file('word/document.xml')!.async('string')
  expect(xml).toContain('Label the drawing.')
  expect(xml).toContain('descr="A square cell"')

  const broken = {
    aids: [
      ...drawnHandout.aids,
      {
        kind: 'reference_sheet',
        title: 'The missing diagram',
        sections: [{ figure: { family: 'geometry', spec: {} } }],
      },
    ],
  }
  const next = await upload('siteAdmin', files(broken), otherPlan, true)
  expect(next.imported).toContain(deckRow(next).id)
  const refusal = await body<{ errors: { message: string }[] }>(await download('siteAdmin'), 422)
  expect(refusal.errors[0]?.message).toContain('handout 2, “The missing diagram”')
}, 60_000)

it('imports the pilot with art and replaces changed decks', async () => {
  const first = await seedRealDeck(pilot, fx.plan.id, 1)
  const deck = await body<Deck>(await wire(`decks/${first.id}?depth=0`, 'teacher'))
  expect(deck).toMatchObject({
    lessonNumber: 1,
    lessonPlan: fx.plan.id,
    subjectGrade: fx.subjectGrade.id,
    substrandId: '99.1',
  })
  const official = Number(deck.officialVersion)
  const original = await version(official)
  expect(original.semver).toBe('1.0.0')
  const stored = await storedVersion(official)
  expect(readDeckSpec(stored.spec)).toEqual(spec)
  expect(readDeckAids(stored.aids)).toEqual(aids)
  for (const visible of [original, await version(official, 'siteAdmin')]) {
    expect(visible.aids).toBeUndefined()
    expect(visible.spec?.build_log).toBeUndefined()
    expect(visible.spec?.figure_coverage).toBeUndefined()
    expect(visible.spec?.hero?.prompt).toBeUndefined()
    expect(visible.spec?.slides?.[0]?.blocks?.[0]?.art_prompt).toBeUndefined()
  }

  const art = async () => {
    const query = `supporting-files?where[lessonPlan][equals]=${fx.plan.id}&where[kind][equals]=deck-art`
    return (await body<{ docs: SupportingFile[] }>(await wire(query, 'teacher'))).docs
  }
  const [picture] = await art()
  expect(picture).toMatchObject({ title: spec.hero.art_id, kind: 'deck-art', lessonNumber: 1 })
  expect((await wire(`supporting-files/file/${picture.filename}`, 'teacher')).status).toBe(200)
  const unchanged = await upload('siteAdmin')
  expect(deckRow(unchanged).status).toBe('unchanged')
  expect(unchanged.imported).toEqual([])
  expect(await art()).toHaveLength(1)

  expect((await save(official)).status).toBe(401)
  expect((await save(official, 'teacher')).status).toBe(403)
  expect((await save(missing, 'editor')).status).toBe(404)
  expect((await promote(official)).status).toBe(401)
  expect((await promote(official, 'editor')).status).toBe(403)
  expect((await promote(missing, 'subjectAdmin')).status).toBe(404)

  const edited = structuredClone(original)
  const recovery = `deck-versions/${official}/recovery`
  for (const [method, suffix] of [
    ['POST', '/start'],
    ['POST', ''],
    ['GET', ''],
    ['DELETE', ''],
    ['GET', '/meta'],
    ['POST', '/meta/cleanup'],
    ['GET', '/unsaved-count'],
  ]) {
    const adminOnly = suffix.startsWith('/meta') || suffix === '/unsaved-count'
    expect((await wire(recovery + suffix, undefined, { method })).status).toBe(401)
    const denied = await wire(recovery + suffix, 'teacher', { method })
    expect(denied.status).toBe(adminOnly ? 403 : 404)
    expect(
      (await wire(`deck-versions/${missing}/recovery${suffix}`, 'siteAdmin', { method })).status,
    ).toBe(404)
  }
  const draftRequest = (method: string, data: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  const { token: started } = await body<{ token: Token }>(
    await wire(recovery + '/start', 'editor', { method: 'POST' }),
  )
  const slide = edited.spec!.slides![0]!
  slide.title = 'Changed slide title'
  edited.spec!.hero!.prompt = 'Forged prompt'
  edited.spec!.goals![0]!.value = 'Changed goal'
  edited.spec!.key_words![0]!.definition = 'Changed definition'
  slide.notes!.say![0]!.value = 'Changed notes'

  // Presentation structure is fixed (owner decision 2026-12-07). A teacher with editing access
  // also may not change answer keys or minutes; nobody may change the rest, or add, remove or
  // reorder anything. Each refusal names what it refused.
  type Spec = NonNullable<DeckVersion['spec']>
  async function refused(role: RoleKey, edit: (spec: Spec) => void, message: string) {
    const candidate = structuredClone(original)
    edit(candidate.spec!)
    const result = await body<{ errors: { message: string }[] }>(
      await save(official, role, candidate),
      403,
    )
    expect(result.errors[0]?.message).toContain(message)
  }
  const reorder = (spec: Spec) => void spec.slides!.reverse()
  const remove = (spec: Spec) => void spec.slides!.pop()
  const add = (spec: Spec) =>
    void spec.slides!.push({ ...structuredClone(spec.slides![0]!), id: undefined })
  const rowsFixed = "Slides can't be added to, removed from or reordered."
  for (const role of ['editor', 'subjectAdmin', 'siteAdmin'] as const) {
    for (const edit of [reorder, remove, add]) await refused(role, edit, rowsFixed)
    await refused(
      role,
      (spec) => void (spec.slides![0]!.phase = 'model'),
      "Slide 1 › phase can't be changed.",
    )
    await refused(
      role,
      (spec) => void (spec.slides![0]!.blocks![1]!.type = 'numbered'),
      "Slide 1 › blocks 2 › type can't be changed.",
    )
    await refused(
      role,
      (spec) => void (spec.slides![1]!.timers![0]!.time = '9:00'),
      "Slide 2 › timers 1 › time can't be changed.",
    )
    await refused(
      role,
      (spec) => void (spec.hero!.art_id = 'new_art'),
      "Hero › art id can't be changed.",
    )
    await refused(
      role,
      (spec) => void (spec.slides![0]!.quiz_links = [{ value: 'https://quiz.example/lesson1' }]),
      "Slide 1 › quiz links can't be added to, removed from or reordered.",
    )
  }
  await refused(
    'editor',
    (spec) => void (spec.slides![1]!.notes!.answer_key![0]!.value = 'Changed key'),
    'Only an administrator can change Slide 2 › notes › answer key 1.',
  )
  await refused(
    'editor',
    (spec) => void (spec.slides![0]!.minutes = 9),
    'Only an administrator can change Slide 1 › minutes.',
  )
  await refused(
    'editor',
    (spec) => void (spec.unit_map_minutes = 9),
    'Only an administrator can change unit map minutes.',
  )
  // Minutes are whole numbers of 0 or more, also when another slide keeps the total right (issue 1293).
  await refused(
    'subjectAdmin',
    (spec) => {
      const [first, second] = spec.slides!
      second!.minutes = second!.minutes! + first!.minutes! + 5
      first!.minutes = -5
    },
    'Slide 1: Minutes must be a whole number, 0 or more.',
  )
  await refused(
    'subjectAdmin',
    (spec) => void (spec.goals_minutes = 1.5),
    'Goals: Minutes must be a whole number, 0 or more.',
  )

  // A draft holds the words only, whatever else the form carried.
  const drafted = structuredClone(edited)
  drafted.spec!.hero!.art_id = 'new_art'
  const { token: captured } = await body<{ token: Token }>(
    await wire(
      recovery,
      'editor',
      draftRequest('POST', {
        generation: started.generation,
        expectedRevision: started.revision,
        document: drafted,
        combineContext: { mergeParent: 9, resolvedKeys: [] },
      }),
    ),
  )
  const draft = await body<{ capture: { content: unknown; combineContext: unknown } }>(
    await wire(recovery, 'editor'),
  )
  expect(draft.capture.content).toMatchObject({
    [`deck.slides:${slide.id}`]: { title: 'Changed slide title' },
  })
  expect(JSON.stringify(draft.capture.content)).not.toContain('Forged prompt')
  expect(JSON.stringify(draft.capture.content)).not.toContain('new_art')
  expect(draft.capture.combineContext).toBeNull()
  expect(await body(await wire(recovery, 'subjectAdmin'))).toEqual({ capture: null })
  expect(await body(await wire(recovery + '/unsaved-count', 'siteAdmin'))).toEqual({
    otherUsers: 1,
    includesCaller: false,
  })
  const metadata = await body<{ captures: { userId: number; revision: number }[] }>(
    await wire(recovery + '/meta', 'siteAdmin'),
  )
  expect(metadata.captures).toEqual([
    expect.objectContaining({ userId: fx.users.editor.id, revision: captured.revision }),
  ])
  expect(metadata.captures[0]).not.toHaveProperty('content')
  expect((await save(official, 'editor', edited, started)).status).toBe(409)
  const copy = await body<{ id: number }>(await save(official, 'editor', edited, captured))
  expect(await body(await wire(recovery, 'editor'))).toEqual({ capture: null })
  const ownRecovery = `deck-versions/${copy.id}/recovery`
  const { token: ownToken } = await body<{ token: Token }>(
    await wire(ownRecovery + '/start', 'editor', { method: 'POST' }),
  )
  await body(
    await wire(
      ownRecovery,
      'editor',
      draftRequest('DELETE', {
        generation: ownToken.generation,
        expectedRevision: ownToken.revision,
      }),
    ),
  )
  await body(await wire(ownRecovery + '/start', 'editor', { method: 'POST' }))
  const { captures } = await body<{ captures: { userId: number; revision: number }[] }>(
    await wire(ownRecovery + '/meta', 'siteAdmin'),
  )
  await body(
    await wire(
      ownRecovery + '/meta/cleanup',
      'siteAdmin',
      draftRequest('POST', {
        userId: fx.users.editor.id,
        expectedRevision: captures[0]!.revision,
      }),
    ),
  )
  expect(await body(await wire(ownRecovery, 'editor'))).toEqual({ capture: null })
  const authored = await version(copy.id, 'editor')
  expect(authored.semver).toBe('1.0.1')
  expect(authored.author).toBe(fx.users.editor.id)
  expect(authored.spec?.slides?.[0]).toMatchObject({
    title: 'Changed slide title',
    phase: original.spec!.slides![0]!.phase,
    minutes: original.spec!.slides![0]!.minutes,
  })
  expect(authored.spec?.hero?.art_id).toBe(spec.hero.art_id)
  expect(authored.spec?.goals?.[0]?.value).toBe('Changed goal')
  expect(authored.spec?.key_words?.[0]?.definition).toBe('Changed definition')
  expect(authored.spec?.slides?.[0]?.notes?.say?.[0]?.value).toBe('Changed notes')
  expect(readDeckAids((await storedVersion(copy.id)).aids)).toEqual(aids)
  expect((await storedVersion(copy.id)).spec?.hero?.prompt).toBe(spec.hero.prompt)

  // An administrator may change answer keys and the listed minutes, beside the words.
  const adminEdit = structuredClone(original)
  adminEdit.aids = []
  adminEdit.spec!.slides![1]!.notes!.answer_key![0]!.value = 'Changed key'
  adminEdit.spec!.slides![1]!.title = 'Changed by an administrator'
  adminEdit.spec!.slides![0]!.minutes = 9
  adminEdit.spec!.unit_map_minutes = 2
  adminEdit.spec!.goals_minutes = 3
  const adminCopy = await body<{ id: number }>(await save(official, 'subjectAdmin', adminEdit))
  const adminVersion = await version(adminCopy.id, 'editor')
  expect(adminVersion.semver).toBe('1.0.2')
  expect(adminVersion.spec?.slides?.map(({ title }) => title)).toEqual(
    adminEdit.spec!.slides!.map(({ title }) => title),
  )
  expect(adminVersion.spec?.slides?.[1]?.notes?.answer_key?.[0]?.value).toBe('Changed key')
  expect(adminVersion.spec?.slides?.[0]).toMatchObject({
    phase: original.spec!.slides![0]!.phase,
    minutes: 9,
  })
  expect(adminVersion.spec).toMatchObject({ unit_map_minutes: 2, goals_minutes: 3 })
  const adminStored = await storedVersion(adminCopy.id)
  expect(readDeckAids(adminStored.aids)).toEqual(aids)
  expect(adminStored.spec?.hero?.prompt).toBe(spec.hero.prompt)
  expect(readDeckSpec(adminStored.spec)).toMatchObject({ build_log: spec.build_log })
  expect((await version(official)).spec).toEqual(original.spec)

  expect(
    (
      await wire(`deck-versions/${official}`, 'siteAdmin', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ spec: { lesson_title_short: 'Do not overwrite' } }),
      })
    ).status,
  ).toBe(403)

  // Making a version Official runs the link check against the version it was edited from, so a
  // version saved before structure was fixed cannot move a link: neither through Make Official
  // nor through a direct write to the pointer.
  const firstPhase = spec.slides[0]!.phase
  const otherPhase = firstPhase === 'model' ? 'explain' : 'model'
  const moved = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: first.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.3',
      sourceVersion: official,
      spec: storeDeckSpec({
        ...spec,
        slides: spec.slides.map((slide, index) =>
          index ? slide : { ...slide, phase: otherPhase },
        ),
      }) as DeckVersion['spec'],
    },
  })
  const phaseChange = `slide 1's phase (${firstPhase} → ${otherPhase})`
  for (const role of ['subjectAdmin', 'siteAdmin'] as const) {
    const refusal = await body<{ errors: { message: string }[] }>(
      await promote(moved.id, role),
      400,
    )
    expect(refusal.errors[0]?.message).toContain(phaseChange)
  }
  const patched = await body<{ errors: { message: string }[] }>(
    await wire(`decks/${first.id}`, 'siteAdmin', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ officialVersion: moved.id }),
    }),
    400,
  )
  expect(patched.errors[0]?.message).toContain(phaseChange)
  expect(
    (await body<Deck>(await wire(`decks/${first.id}?depth=0`, 'teacher'))).officialVersion,
  ).toBe(official)
  // A words-only save from that older version keeps its moved link. Make Official compares with
  // the current Official, not the direct source, so it is still refused; and once the older
  // version is deleted, the outcome is the same.
  const olderDoc = await version(moved.id, 'editor')
  olderDoc.aids = []
  olderDoc.spec!.lesson_title_short = 'Saved from the older version'
  const inherited = await body<{ id: number }>(await save(moved.id, 'subjectAdmin', olderDoc))
  for (const deleteOlder of [false, true]) {
    if (deleteOlder) await fx.payload.delete({ collection: 'deck-versions', id: moved.id })
    const refusal = await body<{ errors: { message: string }[] }>(
      await promote(inherited.id, 'siteAdmin'),
      400,
    )
    expect(refusal.errors[0]?.message).toContain(phaseChange)
  }
  await fx.payload.delete({ collection: 'deck-versions', id: inherited.id })

  // When such an older version is already Official, a words-only edit of it moves nothing that
  // teachers have now: it matches the current Official, so Make Official accepts it.
  const legacyOfficial = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: first.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.4',
      sourceVersion: official,
      spec: storeDeckSpec({
        ...spec,
        slides: spec.slides.map((slide, index) =>
          index ? slide : { ...slide, phase: otherPhase },
        ),
      }) as DeckVersion['spec'],
    },
  })
  await fx.payload.update({
    collection: 'decks',
    id: first.id,
    data: { officialVersion: legacyOfficial.id },
  })
  const legacyDoc = await version(legacyOfficial.id)
  legacyDoc.aids = []
  legacyDoc.spec!.slides![0]!.notes!.say![0]!.value = 'A note edited on the Official version'
  const noteEdit = await body<{ id: number }>(await save(legacyOfficial.id, 'editor', legacyDoc))
  await body(await promote(noteEdit.id, 'siteAdmin'))
  expect(
    (await body<Deck>(await wire(`decks/${first.id}?depth=0`, 'teacher'))).officialVersion,
  ).toBe(noteEdit.id)
  await fx.payload.update({
    collection: 'decks',
    id: first.id,
    data: { officialVersion: official },
  })
  for (const id of [noteEdit.id, legacyOfficial.id]) {
    await fx.payload.delete({ collection: 'deck-versions', id })
  }

  await body(await promote(adminCopy.id, 'subjectAdmin'))
  const current = await body<Deck>(await wire(`decks/${first.id}?depth=0`, 'teacher'))
  expect(current.officialVersion).toBe(adminCopy.id)
  expect(
    (await wire(`deck-versions/${adminCopy.id}`, 'siteAdmin', { method: 'DELETE' })).status,
  ).toBe(409)

  // Issue 772: a changed presentation is kept, and nothing a person made is deleted. While a
  // person's version is Official, the upload adds the next whole version beside it.
  const changed = (title: string) =>
    new File([JSON.stringify({ ...spec, lesson_title_short: title })], 'L1.spec.json')
  // It comes with new bytes for a picture already here. Pictures belong to the lesson, so they
  // would change what the person's Official shows: they are held while the new version waits.
  const pictureRows = (await art()).map(({ id }) => id)
  const recoloured = await sharp({
    create: { width: 8, height: 8, channels: 3, background: '#c62828' },
  })
    .png()
    .toBuffer()
  const waitingZip = new JSZip()
    .file('L1.spec.json', JSON.stringify({ ...spec, lesson_title_short: 'Waiting title' }))
    .file(`art/final/${spec.hero.art_id}.png`, recoloured)
  const waiting = new File([await waitingZip.generateAsync({ type: 'arraybuffer' })], 'waiting.zip')
  const held = `Picture ${spec.hero.art_id} is not changed yet. A teacher's version is the Official presentation for`
  const denied = await sendUpload('subjectAdmin')(
    aresUploadForm('check', [changed('Waiting title')], {
      destinations: { '1': { plan: fx.plan.id, lesson: 1 } },
      replace: [],
    }),
  )
  expect(denied.status).toBe(403)
  const added = await upload('siteAdmin', waiting, fx.plan.id, true)
  expect(deckRow(added)).toMatchObject({
    status: 'new',
    detail: expect.stringContaining('version 2.0.0'),
  })
  expect(added.imported).toContain(deckRow(added).id)
  expect(added.rows.flatMap(({ warnings = [] }) => warnings)).toContainEqual(
    expect.stringContaining(held),
  )
  expect(
    (await body<Deck>(await wire(`decks/${first.id}?depth=0`, 'teacher'))).officialVersion,
  ).toBe(adminCopy.id)
  expect((await art()).map(({ id }) => id)).toEqual(pictureRows)
  // The same files again are already here, and the picture is still held.
  const again = await upload('siteAdmin', waiting)
  expect(deckRow(again).status).toBe('unchanged')
  expect(again.imported).toEqual([])
  expect(again.rows.flatMap(({ warnings = [] }) => warnings)).toContainEqual(
    expect.stringContaining(held),
  )
  expect((await art()).map(({ id }) => id)).toEqual(pictureRows)

  // Over an imported Official it replaces: the same presentation starts again at Official 1.0.0,
  // its imported versions go out of sight, and people's versions stay.
  await fx.payload.update({
    collection: 'decks',
    id: first.id,
    data: { officialVersion: official },
  })
  const uid = (await fx.payload.findByID({ collection: 'decks', id: first.id, depth: 0 })).uid
  const replacement = await upload('siteAdmin', changed('Replacement title'), fx.plan.id, true)
  expect(deckRow(replacement).status).toBe('replace')
  expect(replacement.imported).toEqual([deckRow(replacement).id])
  const newDeck = await body<Deck>(await wire(`decks/${first.id}?depth=0`, 'teacher'))
  expect(newDeck).toMatchObject({ uid, round: 2, title: 'Replacement title' })
  const newVersion = await version(Number(newDeck.officialVersion))
  expect(newVersion.semver).toBe('1.0.0')
  expect(newVersion.spec?.lesson_title_short).toBe('Replacement title')
  expect(readDeckAids((await storedVersion(newVersion.id)).aids)).toEqual({ aids: [] })
  expect((await wire(`deck-versions/${official}`, 'teacher')).status).toBe(404)
  expect((await wire(`deck-versions/${official}`, 'siteAdmin')).status).toBe(200)
  for (const id of [copy.id, adminCopy.id]) {
    expect((await wire(`deck-versions/${id}`, 'editor')).status).toBe(200)
  }
  const history = await body<{ docs: { id: number; semver: string }[] }>(
    await wire(`deck-versions?where[deck][equals]=${first.id}&depth=0`, 'editor'),
  )
  // The waiting 2.0.0 was an import too, so it is replaced with the 1.0.0 it came from.
  expect(history.docs.map(({ id }) => id).sort((a, b) => a - b)).toEqual(
    [copy.id, adminCopy.id, newVersion.id].sort((a, b) => a - b),
  )

  // Neither replaced presentation can come back through this form, even with Replace selected.
  for (const old of [pilot, changed('Waiting title'), waiting]) {
    const refused = await upload('siteAdmin', old, fx.plan.id, true)
    expect(deckRow(refused)).toMatchObject({
      status: 'refused',
      detail: expect.stringMatching(
        /^This is the presentation that was replaced on .+\. Nothing was imported\.$/,
      ),
    })
    expect(refused.imported).toEqual([])
  }
  const kept = await body<Deck>(await wire(`decks/${first.id}?depth=0`, 'teacher'))
  expect(kept).toMatchObject({ officialVersion: newVersion.id, title: 'Replacement title' })
  expect(
    (
      await body<{ totalDocs: number }>(
        await wire(`deck-versions?where[deck][equals]=${first.id}&depth=0`, 'siteAdmin'),
      )
    ).totalDocs,
  ).toBe(history.docs.length + 2)
}, 60_000)

it('allows only a Site administrator to delete a presentation with its versions and drafts', async () => {
  const bundle = minimalBundleContent()
  const substrandId = '99.93'
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Presentation delete plan`, subjectGrade: fx.subjectGrade.id },
  })
  const planVersion = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...bundle,
      meta: { ...bundle.meta, substrand_id: substrandId },
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      title: plan.title,
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: planVersion.id },
  })
  const presentation = await fx.payload.create({
    collection: 'decks',
    data: {
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      lessonNumber: 1,
      substrandId,
      title: `${MARK}Presentation to delete`,
      importFingerprint: 'delete-test',
    },
  })
  const { id: officialId } = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: presentation.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
    },
  })
  await fx.payload.update({
    collection: 'decks',
    id: presentation.id,
    data: { officialVersion: officialId },
  })
  const document = await version(officialId, 'editor')
  document.spec!.lesson_oneliner = 'A saved change'
  const saved = await body<{ id: number }>(await save(officialId, 'editor', document))
  const recovery = `deck-versions/${saved.id}/recovery`
  const started = await body<{ token: Token }>(
    await wire(recovery + '/start', 'editor', { method: 'POST' }),
  )
  const draft = await version(saved.id, 'editor')
  draft.spec!.lesson_oneliner = 'A private draft'
  await body(
    await wire(recovery, 'editor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        generation: started.token.generation,
        expectedRevision: started.token.revision,
        document: draft,
      }),
    }),
  )
  const req = await createLocalReq({}, fx.payload)
  const ownDrafts = () => listOwnCaptures(req, { userId: fx.users.editor.id })
  const isDraft = ({
    collection,
    sourceVersionId,
  }: Awaited<ReturnType<typeof ownDrafts>>[number]) =>
    collection === 'deck-versions' && sourceVersionId === saved.id
  expect((await ownDrafts()).some(isDraft)).toBe(true)

  const path = `decks/${presentation.id}`
  const remove = { method: 'DELETE' }
  expect((await wire(path, undefined, remove)).status).toBe(401)
  for (const role of ['teacher', 'editor', 'subjectAdmin'] as const) {
    expect((await wire(path, role, remove)).status).toBe(403)
  }
  expect((await wire(`decks/${missing}`, 'siteAdmin', remove)).status).toBe(404)
  const otherRecords = async () => ({
    plans: await fx.payload.count({ collection: 'lesson-plans' }),
    planVersions: await fx.payload.count({ collection: 'lesson-bundle-versions' }),
    presentations: await fx.payload.count({
      collection: 'decks',
      where: { id: { not_equals: presentation.id } },
    }),
    files: await fx.payload.count({ collection: 'supporting-files' }),
  })
  const before = await otherRecords()
  await body(await wire(path, 'siteAdmin', remove))
  expect((await wire(path, 'siteAdmin')).status).toBe(404)
  for (const id of [officialId, saved.id]) {
    expect((await wire(`deck-versions/${id}`, 'siteAdmin')).status).toBe(404)
  }
  expect((await ownDrafts()).some(isDraft)).toBe(false)
  expect(await otherRecords()).toEqual(before)
}, 60_000)

it('keeps hidden pilot slides in PowerPoint, leaves them out of PDF, and caches slides and aids', async () => {
  // The builder refuses lesson data without ARES IDs (issue 712); both versions are of one plan.
  const pilotPlan = rawToBundle(withAresIds(pilotBundle))
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Pilot slides`, subjectGrade: fx.subjectGrade.id },
  })
  const planVersion = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...pilotPlan,
      title: `${MARK}Pilot slides v1.0.0`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: planVersion.id },
  })
  // The upload below queues a background render for the Official plan version. This test checks
  // cache misses and hits itself, so it downloads against a second, non-Official plan version.
  const selectedVersion = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...pilotPlan,
      title: `${MARK}Pilot slides v1.0.1`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.1',
    } as never,
  })

  // The upstream illustrations are absent from the fixture. Supply the same local test image for
  // each illustration so the production app can render the complete deck from the file store.
  const image = await readFile(
    new URL('../../src/decks/vendor/data/logos/Seavuria_Logo.png', import.meta.url),
  )
  const tableSlideIndex = 5
  const materialsCue = 'Task GS12 is in the Student Materials document.'
  const specWithTable = {
    ...spec,
    slides: spec.slides.map((slide, index) => {
      if (index !== tableSlideIndex) return slide
      return {
        ...slide,
        materials_cue: materialsCue,
        blocks: [
          {
            type: 'table',
            style: 'normal',
            text: '',
            items: [],
            rows: [
              ['Cell part', 'Function'],
              ['Nucleus', 'Controls cell activities'],
            ],
            template: 'none',
            labels: [],
          },
        ],
      }
    }),
  }
  const zip = new JSZip()
  zip.file('L1.spec.json', JSON.stringify(specWithTable))
  zip.file('L1.aids.json', JSON.stringify(aids))
  for (const id of deckArtIds(spec)) zip.file(`art/final/${id}.png`, image)
  const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'pilot.zip')
  const { id } = await seedRealDeck(file, plan.id, 1)
  const url = `decks/${id}/download`

  expect((await wire(`${url}?as=pptx`)).status).toBe(401)
  expect((await wire(`decks/${missing}/download?as=pdf`, 'teacher')).status).toBe(404)
  expect((await wire(`${url}?as=docx`, 'teacher')).status).toBe(400)
  expect((await wire(`${url}?planVersion=${fx.version.id}`, 'teacher')).status).toBe(404)

  const aidsUrl = `${url}?as=aids`
  expect((await wire(aidsUrl)).status).toBe(401)
  expect((await wire(`decks/${missing}/download?as=aids`, 'teacher')).status).toBe(404)
  expect((await wire(`${aidsUrl}&planVersion=${fx.version.id}`, 'teacher')).status).toBe(404)
  expect((await wire(`${aidsUrl}&deckVersion=${missing}`, 'teacher')).status).toBe(404)
  // Teachers may download aids. Replacing the stored aids still requires an administrator.
  expect(
    (await sendUpload('teacher')(aresUploadForm('check', [specFile, aidsFile({ aids: [] })])))
      .status,
  ).toBe(403)

  const download = async (
    kind: 'pptx' | 'pdf',
    role: RoleKey,
    cache: 'MISS' | 'HIT',
    deckVersion?: number,
  ) => {
    const exact = deckVersion == null ? '' : `&deckVersion=${deckVersion}`
    const response = await wire(`${url}?as=${kind}&planVersion=${selectedVersion.id}${exact}`, role)
    expect(response.status, response.ok ? undefined : await response.text()).toBe(200)
    expect(response.headers.get('x-artifact-cache')).toBe(cache)
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="Biology_Cell_Structure_L1_Slides.${kind}"`,
    )
    expect(response.headers.get('content-type')).toBe(
      kind === 'pdf'
        ? 'application/pdf'
        : 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    )
    return Buffer.from(await response.arrayBuffer())
  }

  const artId = spec.hero.art_id
  const lessonNumber = 1
  const pictureRows = async () =>
    (
      await fx.payload.find({
        collection: 'supporting-files',
        where: {
          and: [
            { lessonPlan: { equals: plan.id } },
            { lessonNumber: { equals: lessonNumber } },
            { kind: { equals: 'deck-art' } },
            { title: { equals: artId } },
          ],
        },
        depth: 0,
      })
    ).docs
  const [oldPicture] = await pictureRows()
  if (!oldPicture?.filename) throw new Error('The deck picture was not stored.')
  // The test runner cannot see the app's upload volume. Point the fixture row at a missing file
  // while keeping the picture ID in the cache key and the original file in storage.
  const setPictureFilename = (filename: string) =>
    fx.payload.db.updateOne({
      collection: 'supporting-files',
      id: oldPicture.id,
      data: { filename },
    })

  const selectedAidsUrl = `${aidsUrl}&planVersion=${selectedVersion.id}`
  const aidsDocxFiles = [
    'Lesson1_01_reference_sheet_Cell_structures.docx',
    'Lesson1_TeacherNotes.docx',
  ]
  try {
    await setPictureFilename(`missing-deck-picture-${oldPicture.id}.png`)
    for (let attempt = 0; attempt < 2; attempt++) {
      const incompleteAids = await wire(selectedAidsUrl, 'editor')
      expect(
        incompleteAids.status,
        incompleteAids.ok ? undefined : await incompleteAids.text(),
      ).toBe(200)
      expect(incompleteAids.headers.get('x-artifact-cache')).toBe('MISS')
      const incompleteFiles = await JSZip.loadAsync(await incompleteAids.arrayBuffer())
      expect(Object.keys(incompleteFiles.files).sort()).toEqual(aidsDocxFiles)
    }
  } finally {
    await setPictureFilename(oldPicture.filename)
  }

  const pptx = await download('pptx', 'editor', 'MISS')
  const slides = await JSZip.loadAsync(pptx)
  const slideFiles = slides.file(/^ppt\/slides\/slide\d+\.xml$/)
  expect(slideFiles).toHaveLength(manifest.slideCount)
  const slideXml = await Promise.all(slideFiles.map((slide) => slide.async('string')))
  expect(slideXml.some((xml) => xml.includes(materialsCue))).toBe(true)
  const hiddenSlides = slideXml.filter((xml) => /<p:sld\b[^>]*\bshow="0"/.test(xml))
  expect(hiddenSlides).toHaveLength(manifest.slides.filter(({ hidden }) => hidden).length)
  expect(hiddenSlides.some((xml) => xml.includes('How these lessons work'))).toBe(true)
  const firstSlide = await slides.file('ppt/slides/slide1.xml')!.async('string')
  expect(firstSlide).toContain(spec.lesson_title_short)
  expect(firstSlide).toContain(spec.hero.alt)
  expect(firstSlide).not.toContain('[illustration:')
  expect(await download('pptx', 'subjectAdmin', 'HIT')).toEqual(pptx)

  const aidsDownload = await wire(selectedAidsUrl, 'editor')
  expect(aidsDownload.status, aidsDownload.ok ? undefined : await aidsDownload.text()).toBe(200)
  expect(aidsDownload.headers.get('content-type')).toBe('application/zip')
  expect(aidsDownload.headers.get('content-disposition')).toBe(
    'attachment; filename="Biology_Cell_Structure_L1_TeacherAids.zip"',
  )
  expect(aidsDownload.headers.get('x-artifact-cache')).toBe('MISS')
  const aidsBytes = Buffer.from(await aidsDownload.arrayBuffer())
  const aidFiles = await JSZip.loadAsync(aidsBytes)
  expect(Object.keys(aidFiles.files).sort()).toEqual([...aidsDocxFiles, 'ReferenceFigures.pdf'])
  const referencePdf = await PDFDocument.load(
    await aidFiles.file('ReferenceFigures.pdf')!.async('nodebuffer'),
  )
  expect(referencePdf.getPageCount()).toBe(1)
  const cachedAids = await wire(selectedAidsUrl, 'editor')
  expect(cachedAids.status).toBe(200)
  expect(cachedAids.headers.get('x-artifact-cache')).toBe('HIT')
  expect(Buffer.from(await cachedAids.arrayBuffer())).toEqual(aidsBytes)
  expect((await wire(aidsUrl)).status).toBe(401)

  const pdf = await download('pdf', 'editor', 'HIT')
  const deckPdf = await PDFDocument.load(pdf)
  expect(deckPdf.getPageCount()).toBe(slideFiles.length - hiddenSlides.length)
  const pageTexts = deckPdf.getPages().map(libreOfficePdfText)
  expect(pageTexts[0]).toContain(spec.lesson_title_short)
  for (const text of pageTexts) expect(text.trim()).not.toBe('')
  expect(pageTexts.join('\n')).not.toContain('How these lessons work')
  const visibleSlides = manifest.slides.filter(({ hidden }) => !hidden)
  const tableSlide = visibleSlides.filter(({ kind }) => kind === 'phase')[tableSlideIndex]!
  expect(pageTexts[visibleSlides.indexOf(tableSlide)]).toContain('GS12')
  expect(pageContents(referencePdf.getPage(0))).toEqual(
    pageContents(deckPdf.getPage(visibleSlides.indexOf(tableSlide))),
  )
  expect(await download('pdf', 'subjectAdmin', 'HIT')).toEqual(pdf)
  expect(await download('pdf', 'siteAdmin', 'HIT')).toEqual(pdf)
  expect((await wire(`${url}?as=pdf`)).status).toBe(401)

  const deck = await body<Deck>(await wire(`decks/${id}?depth=0`, 'teacher'))
  const official = await version(Number(deck.officialVersion))
  const title = 'Inside a cell'
  official.spec!.slides![0]!.title = title
  const revised = await body<{ id: number }>(await save(official.id, 'editor', official))
  expect((await version(revised.id, 'editor')).semver).toBe('1.0.1')
  expect((await wire(`${url}?deckVersion=${missing}`, 'editor')).status).toBe(404)
  expect((await wire(`${url}?deckVersion=latest`, 'editor')).status).toBe(400)
  const revisedSlides = await JSZip.loadAsync(await download('pptx', 'editor', 'MISS', revised.id))
  const revisedText = await Promise.all(
    revisedSlides.file(/^ppt\/slides\/slide\d+\.xml$/).map((slide) => slide.async('string')),
  )
  expect(revisedText.some((text) => text.includes(title))).toBe(true)
  const revisedPdf = await download('pdf', 'editor', 'MISS', revised.id)
  expect(revisedPdf.subarray(0, 5).toString()).toBe('%PDF-')
  expect(await download('pptx', 'editor', 'HIT')).toEqual(pptx)
  const revisedAids = await wire(`${aidsUrl}&deckVersion=${revised.id}`, 'editor')
  expect(revisedAids.status, revisedAids.ok ? undefined : await revisedAids.text()).toBe(200)
  expect(revisedAids.headers.get('x-artifact-cache')).toBe('MISS')
  const revisedZip = await JSZip.loadAsync(await revisedAids.arrayBuffer())
  const notes = await JSZip.loadAsync(
    await revisedZip.file('Lesson1_TeacherNotes.docx')!.async('nodebuffer'),
  )
  expect(await notes.file('word/document.xml')!.async('string')).toContain(title)

  // Check both presentation versions with the Official plan, so the denials test the
  // presentation's own permission. The files above have already exercised the real renderer.
  for (const [role, status] of [
    ['teacher', 404],
    ['otherGrade', 404],
    ['editor', 200],
    ['subjectAdmin', 200],
    ['siteAdmin', 200],
    [undefined, 401],
  ] as const) {
    for (const [versionId, expected] of [
      [revised.id, status],
      [official.id, role ? 200 : 401],
    ]) {
      const paths = [
        `deck-versions/${versionId}?depth=0`,
        `${url}?as=pptx&deckVersion=${versionId}`,
        `${url}?as=pdf&deckVersion=${versionId}`,
        `${aidsUrl}&deckVersion=${versionId}`,
      ]
      for (const path of paths) {
        const response = await wire(path, role)
        expect(response.status, `${role ?? 'Signed out'} ${path}`).toBe(expected)
        await response.arrayBuffer()
      }
    }
  }
  const listed = await body<{ docs: { id: number }[] }>(
    await wire(`deck-versions?where[deck][equals]=${id}&depth=0`, 'teacher'),
  )
  expect(listed.docs.map(({ id }) => id)).toEqual([official.id])
  expect((await wire(`${url}?as=pptx&planVersion=${selectedVersion.id}`, 'teacher')).status).toBe(
    404,
  )

  // A changed picture under the same art id replaces the old one: one row remains, and the next
  // download is rendered again with the new picture. This container cannot see the app's upload
  // volume, so tests/int/deckArtReplace.int.spec.ts checks the files on disk.
  const blank = { create: { width: 8, height: 8, channels: 3 as const, background: '#2e7d32' } }
  const changed = await sharp(blank).png().toBuffer()
  const replaceZip = new JSZip()
  replaceZip.file('L1.spec.json', JSON.stringify(specWithTable))
  replaceZip.file('L1.aids.json', JSON.stringify(aids))
  for (const id of deckArtIds(spec)) {
    replaceZip.file(`art/final/${id}.png`, id === artId ? changed : image)
  }
  const replaceBytes = await replaceZip.generateAsync({ type: 'arraybuffer' })
  const replaceFile = new File([replaceBytes], 'pilot.zip')
  const replaced = await upload('subjectAdmin', replaceFile, plan.id, true)
  expect(deckRow(replaced).status).toBe('unchanged')
  expect(replaced.imported).not.toContain(deckRow(replaced).id)
  expect(replaced.rows.filter(({ status }) => status === 'replace').map(({ id }) => id)).toEqual(
    replaced.imported,
  )

  const rows = await pictureRows()
  expect(rows).toHaveLength(1)
  expect(rows[0]!.id).not.toBe(oldPicture.id)
  expect((await wire(`supporting-files/file/${rows[0]!.filename}`, 'teacher')).status).toBe(200)
  expect((await wire(`supporting-files/file/${oldPicture.filename}`, 'siteAdmin')).status).toBe(404)

  const rerendered = await wire(`${url}?as=pptx&planVersion=${selectedVersion.id}`, 'editor')
  expect(rerendered.status).toBe(200)
  expect(rerendered.headers.get('x-artifact-cache')).toBe('MISS')
  const rerenderedZip = await JSZip.loadAsync(Buffer.from(await rerendered.arrayBuffer()))
  // `file(regex)` returns files only, never the `ppt/media/` directory entry.
  const media = await Promise.all(
    rerenderedZip.file(/^ppt\/media\//).map((entry) => entry.async('nodebuffer')),
  )
  expect(media.some((bytes) => bytes.equals(changed))).toBe(true)
}, 180_000)

it("refuses every role's change to a check for understanding or the IDs, and saves CFU notes (issues 712, 718)", async () => {
  const release = pilotV2Release()
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Plant nutrition`, subjectGrade: fx.subjectGrade.id },
  })
  const planVersion = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...rawToBundle(release.plan),
      title: `${MARK}Plant nutrition v1.0.0`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: planVersion.id },
  })
  const { spec: ninth } = release[9]
  const file = await deckUploadZip({ 9: ninth }, {}, 'L09.zip')
  const seeded = await seedRealDeck(file, plan.id, 9)
  const deck = await body<Deck>(await wire(`decks/${seeded.id}?depth=0`, 'editor'))
  const official = Number(deck.officialVersion)

  // The editor never sees the IDs: they come only from ARES. Of the check it reads the question,
  // options and answer, which it shows locked, and the part (issue 718); never the rest.
  const shown = await version(official, 'editor')
  expect(shown.spec).not.toHaveProperty('lessonId')
  const stored = (await storedVersion(official)).spec!
  const stop = stored.slides![6]!.cfu!
  const seen = shown.spec!.slides![6]!.cfu!
  expect(seen.question).toBe(stop.question)
  expect(seen.options?.map(({ value }) => value)).toEqual(ninth.slides[6]!.cfu!.options)
  expect([seen.answer, seen.part]).toEqual(['B', 1])
  for (const key of ['figure_id', 'module', 'lesson_id', 'returned']) {
    expect(shown.spec!.slides![7]!.cfu, key).not.toHaveProperty(key)
  }
  expect(stop.question).toBe(ninth.slides[6]!.cfu!.question)
  expect(stored.lessonId).toBe(ninth.lessonId)

  // Every download builds from the whole stored spec, the hidden CFU fields included: part 1 shows
  // the question's options and part 2 follows it.
  const expectStops = async (pptx: Buffer) => {
    const zip = await JSZip.loadAsync(pptx)
    const xml = await Promise.all(
      zip.file(/^ppt\/slides\/slide\d+\.xml$/).map((slide) => slide.async('string')),
    )
    const parts = (n: number) => xml.filter((slide) => slide.includes(`PART ${n} OF 2`))
    expect(parts(1)).toHaveLength(1)
    expect(parts(2)).toHaveLength(1)
    for (const option of ninth.slides[6]!.cfu!.options) expect(parts(1)[0]).toContain(option)
  }
  const single = await wire(`decks/${deck.id}/download?as=pptx`, 'teacher')
  expect(single.status, single.ok ? undefined : await single.text()).toBe(200)
  await expectStops(Buffer.from(await single.arrayBuffer()))
  type Spec = NonNullable<DeckVersion['spec']>
  const forged: [string, (spec: Spec) => void][] = [
    [
      "slide 7's check for understanding",
      (spec) => void (spec.slides![6]!.cfu = { ...stop, question: 'A question of my own?' }),
    ],
    [
      "slide 7's check for understanding",
      (spec) =>
        void (spec.slides![6]!.cfu = {
          ...stop,
          options: stop.options!.map((option, index) =>
            index ? option : { ...option, value: 'An option of my own.' },
          ),
        }),
    ],
    ['the unit ID', (spec) => void (spec.unitId = release.plan.META.unitId.replace(/00$/, '99'))],
    ['the lesson ID', (spec) => void (spec.lessonId = release.plan.LESSONS[0]!.lessonId)],
  ]
  for (const role of ['editor', 'subjectAdmin', 'siteAdmin'] as const) {
    for (const [change, edit] of forged) {
      const candidate = structuredClone(shown)
      edit(candidate.spec!)
      const result = await body<{ errors: { message: string }[] }>(
        await save(official, role, candidate),
        403,
      )
      expect(result.errors[0]?.message).toBe(deckLinkChangeMessage([change]))
    }
  }

  // The notes of a CFU slide stay the teacher's to edit; its question and the IDs stay ARES's.
  const candidate = structuredClone(shown)
  candidate.spec!.slides![6]!.notes!.ordered![0]!.items![0]!.value = 'A big idea in my words.'
  const saved = await body<{ id: number }>(await save(official, 'editor', candidate))
  const after = (await storedVersion(saved.id)).spec!
  expect(after.slides![6]!.notes!.ordered![0]!.items![0]!.value).toBe('A big idea in my words.')
  expect(after.slides![6]!.cfu?.question).toBe(stop.question)
  expect(after.slides![6]!.cfu?.options?.map(({ value }) => value)).toEqual(
    stop.options!.map(({ value }) => value),
  )
  expect([after.unitId, after.lessonId]).toEqual([stored.unitId, stored.lessonId])

  // Part 1's answer key in its notes is an administrator's to change (issue 718), by its label.
  const answerKey = (label: string) => {
    const edited = structuredClone(shown)
    const row = edited.spec!.slides![6]!.notes!.ordered!.find((r) => r.label === label)!
    row.items![0]!.value = `${label} in my words.`
    return edited
  }
  for (const label of ['LOOK FOR', 'WHAT EACH WRONG ANSWER MEANS']) {
    const refused = await body<{ errors: { message: string }[] }>(
      await save(official, 'editor', answerKey(label)),
      403,
    )
    expect(refused.errors[0]?.message).toBe(
      `Only an administrator can change the answer key in Slide 7's speaker notes (${label}).`,
    )
  }
  const byAdmin = await body<{ id: number }>(
    await save(official, 'subjectAdmin', answerKey('LOOK FOR')),
  )
  const lookFor = (await storedVersion(byAdmin.id)).spec!.slides![6]!.notes!.ordered!.find(
    (r) => r.label === 'LOOK FOR',
  )!
  expect(lookFor.items![0]!.value).toBe('LOOK FOR in my words.')
}, 150_000)

it('keeps missing ARES ID details out of presentation downloads', async () => {
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Plan without IDs`, subjectGrade: fx.subjectGrade.id },
  })
  // A sub-strand of its own: the 21-slide pilot test keeps its Lesson 1 presentation in 1.1.
  const bundle = rawToBundle(pilotBundle) as { meta: Record<string, unknown> }
  const planVersion = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...bundle,
      meta: { ...bundle.meta, substrand_id: '96.71' },
      title: `${MARK}Plan without IDs v1.0.0`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: planVersion.id },
  })
  const { id } = await seedRealDeck(pilot, plan.id, 1)
  const url = `decks/${id}/download`
  for (const kind of ['pptx', 'pdf'] as const) {
    const result = await body<{ errors: { message: string }[] }>(
      await wire(`${url}?as=${kind}`, 'teacher'),
      422,
    )
    expect(result.errors[0]?.message).toBe(
      "This presentation can't be made right now. Please tell your Subject administrator.",
    )
  }
  const zip = await body<{ errors: { message: string }[] }>(
    await wire(`lesson-plan-presentations/${planVersion.id}?as=pdf`, 'teacher', {
      method: 'POST',
      headers: { Accept: 'application/zip' },
    }),
    422,
  )
  expect(zip.errors[0]?.message).toBe(
    "The presentation for Lesson 1 can't be made right now. Download the other presentations one at a time.",
  )
}, 60_000)

it('authorizes cold and warm presentation ZIPs and invalidates them on promotion', async () => {
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}All slides ZIP`, subjectGrade: fx.subjectGrade.id },
  })
  const bundle = rawToBundle(withAresIds(pilotBundle)) as { meta: Record<string, unknown> }
  const officialPlan = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...bundle,
      meta: { ...bundle.meta, substrand_id: '96.72' },
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      title: `${MARK}All slides ZIP v1.0.0`,
      semver: '1.0.0',
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: officialPlan.id },
  })
  const selected = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...bundle,
      meta: { ...bundle.meta, substrand_id: '96.72' },
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      title: `${MARK}All slides ZIP v1.0.1`,
      semver: '1.0.1',
    } as never,
  })
  const deck = await seedRealDeck(await deckUploadZip({ 1: spec }), plan.id, 1)
  const official = Number(deck.officialVersion)
  const path = `lesson-plan-presentations/${selected.id}?as=pdf`
  const headers = { Accept: 'application/zip' }
  const post = { method: 'POST', headers }
  const get = { method: 'GET', headers }
  const markReplaced = (value: string | null) =>
    drizzleOf(fx.payload).execute(
      sql`UPDATE deck_versions SET replaced_at = ${value}::timestamptz WHERE id = ${official}`,
    )

  const expectRefusals = async () => {
    for (const init of [get, post]) {
      expect((await wire(path, undefined, init)).status).toBe(401)
      expect((await wire(path, 'teacher', init)).status).toBe(404)
      expect(
        (await wire(`lesson-plan-presentations/${missing}?as=pdf`, 'editor', init)).status,
      ).toBe(404)
    }
    // Hide the only presentation without moving the pointer. A caller with no readable
    // presentations gets the same 404 as a plan without any presentations.
    await markReplaced(new Date().toISOString())
    try {
      for (const init of [get, post]) {
        const response = await body(await wire(path, 'editor', init), 404)
        expect(response).toMatchObject({
          errors: [{ message: 'This lesson plan has no presentations.' }],
        })
      }
    } finally {
      await markReplaced(null)
    }
  }
  const download = async (init: RequestInit, cache: 'MISS' | 'HIT') => {
    const response = await wire(path, 'editor', init)
    expect(response.status, response.ok ? undefined : await response.text()).toBe(200)
    expect(response.headers.get('x-artifact-cache')).toBe(cache)
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="Biology_Cell_Structure_Slides_pdf.zip"',
    )
    return Buffer.from(await response.arrayBuffer())
  }

  await expectRefusals()
  expect((await wire(path, 'editor', get)).status).toBe(409)
  const cold = await download(post, 'MISS')
  const zip = await JSZip.loadAsync(cold)
  expect(Object.keys(zip.files)).toEqual(['Biology_Cell_Structure_L1_Slides.pdf'])
  const slidePdf = await zip.file('Biology_Cell_Structure_L1_Slides.pdf')!.async('nodebuffer')
  expect(slidePdf.subarray(0, 5).toString()).toBe('%PDF-')
  await expectRefusals()
  expect(await download(get, 'HIT')).toEqual(cold)
  expect(await download(post, 'HIT')).toEqual(cold)
  const prepared = await wire(path, 'editor', { method: 'POST' })
  expect(prepared.headers.get('x-artifact-cache')).toBe('HIT')
  expect(await body(prepared)).toEqual({ state: 'ready' })

  const revised = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.1',
      spec: storeDeckSpec({
        ...spec,
        goals_caption: 'A new Official presentation',
      }) as DeckVersion['spec'],
    },
  })
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: revised.id },
  })
  expect((await wire(path, 'editor', get)).status).toBe(409)
}, 180_000)
