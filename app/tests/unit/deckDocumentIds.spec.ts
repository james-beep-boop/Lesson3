/**
 * Issue 1201: permanent document IDs of presentations, teacher notes, reference figures and handouts.
 * The writes themselves are pinned in `tests/int/deckUploadIdentity.int.spec.ts`.
 */
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import type { PayloadRequest } from 'payload'
import { expect, it, vi } from 'vitest'

import { deckAidsErrors } from '../../src/decks/aids'
import { buildAidsZip } from '../../src/decks/buildAids'
import { deckImportFingerprint } from '../../src/decks/importFiles'
import { deckArtifactKeys } from '../../src/decks/renderVersion'
import { deckSpecErrors } from '../../src/decks/spec'
import {
  comparableDeckContent,
  deckFieldSplit,
  readDeckAids,
  readDeckSpec,
  storeDeckAids,
  storeDeckSpec,
} from '../../src/decks/storage'
import rawBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { writeImportDeck } from '../../src/decks/importDeck'
import { newDocumentIds, sameStoredDocumentIds } from '../../src/decks/versionIdentity'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import type { PlanDestination, UploadInput } from '../../src/ingest/aresUpload/types'
import { deckReleaseFingerprint } from '../../src/lib/identity/deckReleaseFingerprint'
import { pdfInfo } from '../helpers/pdfInfo'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const documents = {
  Presentation: 'ARES-D-00000001',
  TeacherNotes: 'ARES-D-00000002',
  ReferenceFigures: 'ARES-D-00000003',
}
const HANDOUTS = ['ARES-D-0000000A', 'ARES-D-0000000B']
const plain = pilotDeckSpec() as Record<string, unknown> & ReturnType<typeof pilotDeckSpec>
const spec = { ...plain, documents }
const handout = (title: string, documentId?: string) => ({
  kind: 'evidence_card',
  title,
  slide: plain.slides[0]!.title,
  intro: 'Read the card.',
  sections: [{ text: 'A cell.' }],
  ...(documentId ? { documentId } : {}),
})
const aids = { aids: [handout('One', HANDOUTS[0]), handout('Two', HANDOUTS[1])] }
const plainAids = { aids: [handout('One'), handout('Two')] }

it('accepts the IDs, some of them, or none', () => {
  for (const raw of [plain, spec, { ...plain, documents: { TeacherNotes: 'ARES-D-00000002' } }])
    expect(deckSpecErrors(raw)).toEqual([])
  for (const raw of [plainAids, aids, { aids: [handout('One'), aids.aids[1]] }])
    expect(deckAidsErrors(raw)).toEqual([])
})

const malformed = [
  'ARES-D-0000000',
  'ARES-D-000000001',
  'ARES-D-0000000I',
  'ARES-d-00000001',
  'ARES-L-00000001',
]
it.each<[name: string, documents: unknown, message: string]>([
  ['an empty group', {}, 'documents: give at least one document ID, or leave out documents'],
  ['an unknown kind', { Slides: 'ARES-D-00000001' }, 'documents.Slides: unexpected key'],
  ['a list', [], 'documents: expected object, got array'],
  ['null', null, 'documents: expected object, got null'],
  ['a missing ID', { Presentation: null }, 'documents.Presentation: expected string, got null'],
  ...malformed.map((id): [string, unknown, string] => [
    `the ID ${id}`,
    { Presentation: id },
    `documents.Presentation: "${id}" does not match pattern /^ARES-D-[0-9A-HJKMNP-TV-Z]{8}$/`,
  ]),
  [
    'one ID for two documents',
    { Presentation: 'ARES-D-00000001', ReferenceFigures: 'ARES-D-00000001' },
    'documents.ReferenceFigures: duplicate ARES-D-00000001 (also documents.Presentation)',
  ],
])('refuses a spec with %s', (_, value, message) => {
  expect(deckSpecErrors({ ...plain, documents: value })).toEqual([message])
})

it('refuses a malformed, repeated or misplaced handout ID', () => {
  expect(deckAidsErrors({ aids: [handout('One', 'ARES-D-1')] })).toEqual([
    'aids[0].documentId: "ARES-D-1" does not match pattern /^ARES-D-[0-9A-HJKMNP-TV-Z]{8}$/',
  ])
  expect(
    deckAidsErrors({ aids: [handout('One', HANDOUTS[0]), handout('Two', HANDOUTS[0])] }),
  ).toEqual([`aids[1].documentId: duplicate ${HANDOUTS[0]} (also aids[0].documentId)`])
  expect(deckAidsErrors({ ...plainAids, documentId: HANDOUTS[0] })).toEqual([
    'documentId: unexpected key',
  ])
})

it('stores and reads back the IDs, each handout with its own', () => {
  expect(readDeckSpec(storeDeckSpec(spec))).toEqual(spec)
  expect(readDeckAids(storeDeckAids(aids).aids)).toEqual(aids)
  // A version without IDs reads back without the keys, so its files do not change.
  expect(readDeckSpec({ ...storeDeckSpec(plain), documents: { Presentation: null } })).toEqual(
    plain,
  )
})

it.each([false, true])(
  'keeps the IDs on a save, whatever it sends (administrator: %s)',
  (admin) => {
    const source = {
      spec: { ...storeDeckSpec({ ...plain, slides: [] }), documents },
      ...storeDeckAids(aids),
    }
    for (const sent of [undefined, {}, null, { Presentation: 'ARES-D-ZZZZZZZZ' }]) {
      const data = {
        spec: { lesson_oneliner: 'New words.', ...(sent === undefined ? {} : { documents: sent }) },
        aids: [{ documentId: 'ARES-D-ZZZZZZZZ' }],
      }
      const saved = deckFieldSplit.restrict(
        deckFieldSplit.prepare(data, source, true),
        source,
        admin,
        (message) => {
          throw new Error(message)
        },
      )
      expect(saved.spec).toMatchObject({ lesson_oneliner: 'New words.', documents })
      expect(readDeckAids(saved.aids)).toEqual(aids)
    }
  },
)

it('leaves the IDs out of the content comparison and both fingerprints', () => {
  const file = { title: 'L1', lessonNumber: 1, artIds: new Set<string>() }
  expect(deckImportFingerprint({ ...file, raw: spec, aids })).toBe(
    deckImportFingerprint({ ...file, raw: plain, aids: plainAids }),
  )
  expect(deckReleaseFingerprint(spec, aids)).toBe(deckReleaseFingerprint(plain, plainAids))
  expect(deckReleaseFingerprint(spec)).toBe(deckReleaseFingerprint(plain))
  const stored = { spec: storeDeckSpec(plain), ...storeDeckAids(plainAids) }
  const withIds = { spec: storeDeckSpec(spec), ...storeDeckAids(aids) }
  expect(comparableDeckContent(withIds)).toBe(comparableDeckContent(stored))
  expect(sameStoredDocumentIds(stored, structuredClone(stored))).toBe(true)
  expect(sameStoredDocumentIds(stored, withIds)).toBe(false)
  expect(sameStoredDocumentIds(stored, { ...stored, aids: storeDeckAids(aids).aids })).toBe(false)
})

it('caches files made with and without the IDs apart, and keeps the old name without IDs', () => {
  const inputs = { versionId: 3, planVersionId: 7, lessonNumber: 1, pictures: [] }
  const without = deckArtifactKeys(inputs)
  expect(deckArtifactKeys({ ...inputs, documents: undefined })).toEqual(without)
  expect(without.slidesScope).toMatch(/:deck-version:3:plan-version:7:lesson:1:art:$/)
  const with_ = deckArtifactKeys({ ...inputs, documents })
  expect(with_.pptxKey).not.toBe(without.pptxKey)
  expect(with_.pdfKey).not.toBe(without.pdfKey)
})

it('writes the reference figures ID into ReferenceFigures.pdf, and nothing without one', async () => {
  const bundle = withAresIds(rawBundle)
  const figures = await PDFDocument.create()
  figures.addPage()
  const pdf = Buffer.from(await figures.save())
  const read = async (raw: object, handouts: object = aids) => {
    const zip = await JSZip.loadAsync(
      await buildAidsZip(raw, bundle, 1, handouts, new Date('2026-03-04T05:06:08Z'), pdf),
    )
    return zip.file('ReferenceFigures.pdf')!.async('nodebuffer')
  }
  const [withId, without, otherIds] = await Promise.all([
    read(spec),
    read(plain, plainAids),
    read({ ...plain, documents: { ...documents, ReferenceFigures: undefined } }),
  ])
  const { unitId } = bundle.META
  const { lessonId } = bundle.LESSONS[0]!
  const before = await pdfInfo(without)
  expect(await pdfInfo(withId)).toEqual({
    ...before,
    documentId: documents.ReferenceFigures,
    kind: 'ReferenceFigures',
    unitId,
    lessonId,
    docPropsVersion: '1',
    Keywords: `${documents.ReferenceFigures} ${unitId} ${lessonId}`,
  })
  // One update after the file as it is without an ID.
  expect(withId.subarray(0, without.length).equals(without)).toBe(true)
  expect(before).not.toHaveProperty('documentId')
  expect(before).not.toHaveProperty('Keywords')
  expect(otherIds.equals(without)).toBe(true)
}, 60_000)

// The upload check, on a presentation that is already here.

const unit = withAresIds(rawBundle)
const ids = { unitId: unit.META.unitId, lessonId: unit.LESSONS[0]!.lessonId }
const plan: PlanDestination = {
  id: 1,
  official: 2,
  subjectGrade: 3,
  unitId: ids.unitId,
  lessonIds: unit.LESSONS.map(({ lessonId }) => lessonId),
  subject: 'Biology',
  grade: 10,
  title: 'Cell Structure',
  substrandId: '1.1',
  prefix: 'Biology_Cell_Structure',
  outputDir: '',
  lessons: unit.LESSONS.map(({ number, title }) => ({ number, title })),
}
const DECK = 5

type Files = { spec?: object; aids?: object }
function request(saved: Files, holders: object[] = [], role = 'siteAdmin') {
  const raw = { ...plain, ...ids, ...saved.spec }
  const rows = storeDeckAids({ ...plainAids, ...saved.aids }).aids as object[]
  const version = {
    id: 8,
    semver: '1.0.0',
    releaseFingerprint: 'ares-deck-v1:sha256:0',
    spec: storeDeckSpec(raw),
    aids: rows.map((row, i) => ({ ...row, id: `row-${i}` })),
  }
  const importFingerprint = deckImportFingerprint({
    raw,
    aids: plainAids,
    title: '',
    lessonNumber: 1,
    artIds: new Set(),
  })
  const deck = { id: DECK, lessonPlan: 1, substrandId: '1.1', lessonNumber: 1, officialVersion: 8 }
  const official = {
    id: 2,
    meta: { substrand_id: '1.1' },
    lessons: unit.LESSONS.map(({ number, lessonId }) => ({ number, lessonId })),
  }
  const execute = vi.fn(async (_query: unknown) => ({ rows: holders }))
  const req = {
    user: { id: 1, collection: 'users', roles: [role] },
    transactionID: 'tx',
    payload: {
      db: { drizzle: { execute }, sessions: { tx: { db: { execute } } } },
      find: async ({ collection }: { collection: string }) => ({
        docs: collection === 'decks' ? [{ ...deck, importFingerprint }] : [version],
      }),
      findByID: async ({ collection }: { collection: string }) =>
        ({ 'lesson-plans': { officialVersion: 2 }, 'lesson-bundle-versions': official })[
          collection
        ] ?? version,
    },
  } as unknown as PayloadRequest
  return { req, execute }
}

const input = (id: string, file: string, json: object, declared: string): UploadInput => ({
  id,
  file,
  path: file,
  set: 'batch',
  bytes: Buffer.from(JSON.stringify(json)),
  json: json as Record<string, unknown>,
  declared,
  warnings: [],
})
const deckFiles = ({ spec: extra, aids: handouts }: Files, folder = 'a', own: object = ids) => [
  input(`${folder}-spec`, `${folder}/L1.spec.json`, { ...plain, ...own, ...extra }, 'lesson-deck'),
  input(
    `${folder}-aids`,
    `${folder}/L1.aids.json`,
    { ...own, ...plainAids, ...handouts },
    'teacher-aids',
  ),
]
const check = (req: PayloadRequest, inputs: UploadInput[]) =>
  checkAresUpload(
    req,
    inputs,
    'digest',
    { destinations: {}, replace: [] },
    { officialPlans: [plan] },
  )

const withIds = { spec: { documents }, aids }
const held = (kind: string, deck: number | null, id = documents.Presentation) => ({
  id,
  kind,
  deck,
  name: 'Cells',
})

it('adds the IDs to an unchanged presentation instead of making a version', async () => {
  const { req, execute } = request({})
  const { ctx, report } = await check(req, deckFiles(withIds))
  expect(report.rows).toMatchObject([
    {
      status: 'new',
      detail:
        'You already have this presentation (version 1.0.0). Its document IDs are added to that version. Nothing else changes.',
    },
    { status: 'new', detail: 'You already have these. Their document IDs are added.' },
  ])
  const tx = { req, deckVersions: [] as number[] }
  execute.mockClear()
  for (const write of ctx.write) await write(tx as never, new Set(['a-spec', 'a-aids']))
  expect(tx.deckVersions).toEqual([8]) // Official, so its files are prepared again
  // who has the IDs now, then the version, the presentation and two handouts
  expect(execute).toHaveBeenCalledTimes(5)
})

it.each([
  ['a lesson plan in the same upload', held('LessonSequence', null)],
  ['another presentation', held('Presentation', 6)],
  ['a handout of another presentation', held('Handout', 6, HANDOUTS[1])],
])('adds nothing when %s has taken an ID since the check', async (_, holder) => {
  const { req, execute } = request({})
  const { ctx } = await check(req, deckFiles(withIds))
  execute.mockClear()
  execute.mockResolvedValue({ rows: [holder] })
  const tx = { req, deckVersions: [] as number[] }
  await expect(ctx.write[0]!(tx as never, new Set(['a-spec', 'a-aids']))).rejects.toMatchObject({
    status: 409,
    message: expect.stringContaining(`${holder.id} already belongs to ${holder.kind}`),
  })
  expect(execute).toHaveBeenCalledOnce() // the lookup only
  expect(tx.deckVersions).toEqual([])
})

it.each([
  ['the same IDs', withIds, withIds],
  ['no IDs, for a presentation that has them', withIds, {}],
])('changes nothing for a file with %s', async (_, saved, file) => {
  const { ctx, report } = await check(request(saved).req, deckFiles(file))
  expect(report.rows.map(({ status }) => status)).toEqual(['unchanged', 'unchanged'])
  expect(ctx.write).toEqual([])
})

it('adds only the IDs that are missing', async () => {
  const saved = { spec: { documents: { Presentation: documents.Presentation } }, aids }
  const { report } = await check(request(saved).req, deckFiles(withIds))
  expect(report.rows.map(({ status }) => status)).toEqual(['new', 'unchanged'])
})

// The builders stop when only some of the documents have an ID (issue 1212).
const { Presentation, TeacherNotes, ReferenceFigures } = documents
it.each<[name: string, file: Files, missing: string]>([
  [
    'the presentation',
    { ...withIds, spec: { documents: { TeacherNotes } } },
    'documents.Presentation',
  ],
  [
    'the teacher notes',
    { ...withIds, spec: { documents: { Presentation, ReferenceFigures } } },
    'documents.TeacherNotes',
  ],
  [
    'one handout',
    { ...withIds, aids: { aids: [aids.aids[0], handout('Two')] } },
    'aids[1].documentId',
  ],
  ['every handout', { spec: { documents } }, 'aids[0].documentId, aids[1].documentId'],
  ['everything but the handouts', { aids }, 'documents.Presentation, documents.TeacherNotes'],
])('refuses files without the ID of %s', async (_, file, missing) => {
  // New here, saved without IDs, and saved with them all.
  const absent = request({})
  Object.assign(absent.req.payload, { find: async () => ({ docs: [] }) })
  for (const { req } of [absent, request({}), request(withIds)]) {
    const { ctx, report } = await check(req, deckFiles(file))
    expect(report.rows).toMatchObject([
      {
        status: 'refused',
        detail: `Some documents of this presentation have a document ID, but others do not. Ask whoever made the files. Technical details: missing ${missing}.`,
      },
      { status: 'refused' },
    ])
    expect(ctx.write).toEqual([])
  }
})

// The lesson plan gives the IDs the presentation leaves out, so the handouts must agree with it.
const otherUnit = { unitId: 'ARES-U-ZZZZZZZZ' }
const otherLesson = { lessonId: 'ARES-L-ZZZZZZZZ' }
it.each<[name: string, spec: object, aids: object, refused?: string]>([
  ['another lesson', {}, otherLesson, `lessonId ARES-L-ZZZZZZZZ, not ${ids.lessonId}`],
  ['the next lesson', {}, { ...ids, lessonId: plan.lessonIds![1] }, `not ${ids.lessonId}`],
  ['another unit', {}, otherUnit, `unitId ARES-U-ZZZZZZZZ, not ${ids.unitId}`],
  ['another lesson of the unit', { unitId: ids.unitId }, otherLesson, `not ${ids.lessonId}`],
  ['another unit, same lesson', { lessonId: ids.lessonId }, otherUnit, `not ${ids.unitId}`],
  ['the same lesson', {}, ids],
  ['no lesson', {}, {}],
])('checks handouts that name %s against the lesson plan', async (_, own, aidsOwn, refused) => {
  // A match by title needs the plan's titles, and a folder that agrees with the subject.
  const titles = {
    unit_map_titles: plan.lessons.map(({ title }) => title),
    lesson_title_short: plan.lessons[0]!.title,
  }
  const files = (extra: Files) => [
    deckFiles({ spec: { ...titles, ...extra.spec } }, 'Biology', own)[0]!,
    deckFiles(extra, 'Biology', aidsOwn)[1]!,
  ]
  const absent = () => {
    const { req } = request({})
    return Object.assign(req, { payload: { ...req.payload, find: async () => ({ docs: [] }) } })
  }
  // New here, and saved without IDs.
  for (const req of [absent(), request({ spec: titles }).req]) {
    const { ctx, report } = await check(req, files(withIds))
    expect(report.rows.map(({ status }) => status)).toEqual(
      Array(2).fill(refused ? 'refused' : 'new'),
    )
    if (!refused) continue
    expect(report.rows[0]!.detail).toContain('The handouts belong to a different lesson')
    expect(report.rows[0]!.detail).toContain(refused)
    expect(ctx.write).toEqual([])
  }
  // Files without document IDs are accepted as before.
  const { report } = await check(absent(), files({}))
  expect(report.rows.map(({ status }) => status)).toEqual(['new', 'new'])
})

it("accepts a presentation without teacher aids that has its spec's IDs, or none", async () => {
  const { req } = request({})
  Object.assign(req.payload, { find: async () => ({ docs: [] }) })
  for (const spec of [{ documents }, { documents: { Presentation, TeacherNotes } }, {}]) {
    const { report } = await check(req, deckFiles({ spec }).slice(0, 1))
    expect(report.rows).toMatchObject([{ status: 'new' }])
  }
})

it.each([
  ['its presentation', { spec: { documents: { Presentation: 'ARES-D-ZZZZZZZZ' } } }],
  ['a handout', { aids: { aids: [handout('One', 'ARES-D-ZZZZZZZZ'), aids.aids[1]] } }],
  [
    'handouts in the other order',
    { aids: { aids: [handout('One', HANDOUTS[1]), handout('Two', HANDOUTS[0])] } },
  ],
  // The IDs of handouts that are here stay with them, also when the file leaves one off (review R1).
  [
    'a second handout, taken from the first',
    { aids: { aids: [handout('One'), handout('Two', HANDOUTS[0])] } },
    { aids: { aids: [handout('One', HANDOUTS[0]), handout('Two')] } },
  ],
  [
    'a first handout, taken from the second',
    { aids: { aids: [handout('One', HANDOUTS[1]), handout('Two')] } },
    { aids: { aids: [handout('One'), handout('Two', HANDOUTS[1])] } },
  ],
])('refuses another ID for %s', async (_, file, saved: Files = withIds) => {
  const { ctx, report } = await check(request(saved).req, deckFiles(file))
  expect(report.rows).toMatchObject([
    {
      status: 'refused',
      detail:
        'The document IDs do not match this saved presentation. Check the document IDs in the upstream file.',
    },
    { status: 'refused' },
  ])
  expect(ctx.write).toEqual([])
})

it('gives the handouts that have no ID theirs, and leaves the others', () => {
  const stored = (first: string | null, second: string | null) => ({
    id: 8,
    spec: {},
    aids: [
      { id: 'row-0', documentId: first },
      { id: 'row-1', documentId: second },
    ],
  })
  const file = (first?: string, second?: string) => ({
    raw: {},
    aids: { aids: [handout('One', first), handout('Two', second)] },
  })
  const [a, b] = HANDOUTS
  const added = (row: string, id: string) => ({ documents: {}, aids: [{ row, id }] })
  expect(newDocumentIds(stored(a, null) as never, file(a, b))).toEqual(added('row-1', b))
  expect(newDocumentIds(stored(a, null) as never, file(undefined, b))).toEqual(added('row-1', b))
  expect(newDocumentIds(stored(a, b) as never, file())).toBeNull()
  // A stored handout's ID given to the presentation itself.
  expect(
    newDocumentIds(stored(a, null) as never, { raw: { documents: { Presentation: a } } }),
  ).toBe('conflict')
})

it('matches a handout by its ID, not by its position', () => {
  const [a, b] = HANDOUTS
  const stored = {
    id: 8,
    spec: {},
    aids: [
      { id: 'row-0', documentId: a },
      { id: 'row-1', documentId: null },
    ],
  }
  const file = (first: string | undefined, second: string | undefined) => ({
    raw: {},
    aids: { aids: [handout('Same', first), handout('Same', second)] },
  })
  // Two handouts with the same content: the new ID is listed first, the known ID second.
  expect(newDocumentIds(stored as never, file(b, a))).toEqual({
    documents: {},
    aids: [{ row: 'row-1', id: b }],
  })
  expect(newDocumentIds(stored as never, file(a, b))).toEqual({
    documents: {},
    aids: [{ row: 'row-1', id: b }],
  })
  // A new ID with no row left that has none is refused.
  expect(newDocumentIds(stored as never, file(b, 'ARES-D-0000000C'))).toBe('conflict')
  // Different handouts are not interchangeable: the known ID may not move to the other one.
  expect(
    newDocumentIds(stored as never, {
      raw: {},
      aids: { aids: [handout('One'), handout('Two', a)] },
    }),
  ).toBe('conflict')
})

it('refuses an ID that the presentation and a handout share', async () => {
  const shared = { aids: [handout('One', documents.TeacherNotes), handout('Two')] }
  const { report } = await check(request({}).req, deckFiles({ spec: { documents }, aids: shared }))
  expect(report.rows[0]).toMatchObject({
    status: 'refused',
    detail: `Another document already uses a document ID in these files. Ask whoever made the files. Technical details: aids[0].documentId: duplicate ${documents.TeacherNotes} (also documents.TeacherNotes).`,
  })
  expect(report.rows[1]!.status).toBe('refused')
})

it.each([
  ['a lesson plan document', held('LessonSequence', null), 'refused'],
  ['another presentation', held('Presentation', 6), 'refused'],
  ['another document of this presentation', held('TeacherNotes', DECK), 'refused'],
  ['a handout of another presentation', held('Handout', 6, HANDOUTS[1]), 'refused'],
  ['this same document', held('Presentation', DECK), 'new'],
  ['this same handout', held('Handout', DECK, HANDOUTS[1]), 'new'],
])('checks an ID already held by %s', async (_, holder, status) => {
  const { report } = await check(request({}, [holder]).req, deckFiles(withIds))
  expect(report.rows.map((row) => row.status)).toEqual([status, status])
  if (status === 'refused')
    expect(report.rows[0]!.detail).toContain(
      `${holder.id} already belongs to ${holder.kind} of “Cells”`,
    )
})

// A version may be one that only Site administrators can read (review R4).
it.each([
  [held('LessonSequence', null), 'LessonSequence of a lesson plan.'],
  [held('Presentation', 6), 'Presentation of another presentation.'],
  [held('Handout', DECK), 'Handout of this presentation.'],
])('names no title to a subject administrator: %o', async (holder, owner) => {
  const { req } = request({}, [{ ...holder, name: 'Secret title' }], 'teacher')
  ;(req.user as unknown as { assignments: object[] }).assignments = [
    { subjectGrade: 3, role: 'subjectAdmin' },
  ]
  const { report } = await check(req, deckFiles(withIds))
  expect(report.rows[0]!.detail).toContain(`${holder.id} already belongs to ${owner}`)
  expect(JSON.stringify(report)).not.toContain('Secret title')
})

it('checks again when it writes, as a lesson plan in the same upload may take an ID', async () => {
  const { req } = request({}, [held('LessonSequence', null)])
  const target = { lessonPlan: 1, subjectGrade: 3, substrandId: '1.1', lessonNumber: 1 }
  const file = { title: 'Cells', raw: spec, lessonNumber: 1, artIds: new Set<string>() }
  await expect(writeImportDeck(req, target, file)).rejects.toMatchObject({
    status: 409,
    message: expect.stringContaining('already belongs to LessonSequence of “Cells”'),
  })
})

it('refuses two presentations in one upload that share an ID', async () => {
  const second = { ...ids, lessonId: unit.LESSONS[1]!.lessonId }
  const { report } = await check(request({}).req, [
    ...deckFiles({ spec: { documents } }),
    ...deckFiles({ aids: { aids: [handout('One', documents.TeacherNotes)] } }, 'b', second),
  ])
  expect(report.rows.map(({ status }) => status)).toEqual(Array(4).fill('refused'))
  expect(report.rows[0]!.detail).toContain('is also in b/L1.spec.json or its handouts')
  expect(report.rows[2]!.detail).toContain('is also in a/L1.spec.json or its handouts')
})

it('lets only a Site administrator add IDs to a presentation that is here', async () => {
  const { req } = request({}, [], 'teacher')
  ;(req.user as unknown as { assignments: object[] }).assignments = [
    { subjectGrade: 3, role: 'subjectAdmin' },
  ]
  const { ctx, report } = await check(req, deckFiles(withIds))
  expect(report.rows.map(({ status, denied }) => [status, denied])).toEqual([
    ['refused', true],
    ['refused', true],
  ])
  expect(ctx.write).toEqual([])
})

it('says what is wrong with an ID, even when nothing names the kind of file', async () => {
  const [specFile, aidsFile] = deckFiles({
    spec: { documents: { Presentation: 'ARES-D-1' } },
    aids: { aids: [handout('One', 'ARES-D-1')] },
  })
  const { report } = await check(request({}).req, [
    { ...specFile!, declared: undefined },
    { ...aidsFile!, declared: undefined },
  ])
  expect(report.rows.map(({ detail }) => detail)).toEqual([
    expect.stringContaining('documents.Presentation: "ARES-D-1" does not match'),
    expect.stringContaining('aids[0].documentId: "ARES-D-1" does not match'),
  ])
})
