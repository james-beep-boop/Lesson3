import { sql } from '@payloadcms/db-postgres'
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { DeckVersions } from '../../src/collections/DeckVersions'
import planFixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import deckFixture from '../../src/decks/vendor/fixtures/L9.spec.json'
import { readablePlanDecks } from '../../src/endpoints/downloadPlanDecks'
import { recentlyDeletedEndpoints } from '../../src/endpoints/recentlyDeleted'
import { ingestItems } from '../../src/ingest'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { commitAresUpload } from '../../src/ingest/aresUpload/commit'
import { readAresUpload } from '../../src/ingest/aresUpload/inputs'
import { selectedRows } from '../../src/ingest/aresUpload/selection'
import type { UploadChoices } from '../../src/ingest/aresUpload/types'
import { listDeletedItems } from '../../src/lib/deletedItems'
import { deckOnPlanVersion } from '../../src/lib/derivedLessonEffects'
import { readRemovedDocuments } from '../../src/lib/readRemovedDocuments'
import { relId } from '../../src/lib/relId'
import { drizzleOf } from '../helpers/db'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

const lessonId = (number: number) => `ARES-L-DK70210${number}`
const ids = { unitId: 'ARES-U-DK702100', lessonId: lessonId(3) }
const choices: UploadChoices = { destinations: {}, replace: [], replaceAll: false }
const spec = { ...deckFixture, ...ids }
const aids = {
  ...ids,
  aids: [
    {
      kind: 'reference_sheet',
      title: 'Handout',
      slide: 'Old slide title',
      intro: 'Read the handout.',
      sections: [],
    },
  ],
}
const jsonFile = (name: string, data: unknown) => new File([JSON.stringify(data)], name)
let fx: RoleFixture
let planId: number
let reordered: ReturnType<typeof source>

function source() {
  return {
    ...planFixture,
    schemaVersion: '1.2.0',
    META: {
      ...planFixture.META,
      subject: fx.subject.name,
      grade: fx.subjectGrade.grade,
      unitId: ids.unitId,
      filePrefix: `${MARK}deck-ids`,
      titleDoc: `${MARK}Acids and Bases`,
      substrand_id: '3.1',
      substrand_name: 'Acids and Bases',
    },
    UNIT: null,
    FINAL_EXPLANATION: null,
    SUMMARY_TABLE: null,
    LESSONS: planFixture.LESSONS.slice(0, 5).map((lesson, index) => ({
      ...lesson,
      lessonId: lessonId(index + 1),
    })),
  }
}

async function upload(files: File[], picks = choices) {
  const req = await createLocalReq(
    { user: { ...fx.users.siteAdmin, collection: 'users' } },
    fx.payload,
  )
  const { inputs, digest } = await readAresUpload(files)
  const check = () => checkAresUpload(req, inputs, digest, picks)
  const checked = await check()
  const { rows } = checked.report
  const selected = selectedRows(rows, picks)
  return { rows, selected, commit: () => commitAresUpload(checked, selected, check) }
}

async function officialPlan() {
  const plan = await fx.payload.findByID({ collection: 'lesson-plans', id: planId, depth: 0 })
  return fx.payload.findByID({
    collection: 'lesson-bundle-versions',
    id: relId(plan.officialVersion)!,
    depth: 0,
  })
}

const decks = () =>
  fx.payload.find({ collection: 'decks', where: { lessonPlan: { equals: planId } }, depth: 0 })

const storedVersion = (id: number) =>
  fx.payload.findByID({ collection: 'deck-versions', id, depth: 0, showHiddenFields: true })

/** Save as new version through the real endpoint, as a Teacher with editing access. */
async function saveNew(
  version: { id: number; updatedAt: string },
  data: Record<string, unknown>,
): Promise<Response> {
  const save = (DeckVersions.endpoints || []).find(({ path }) => path === '/:id/save-as-new')!
  const req = await createLocalReq(
    { user: { ...fx.users.editor, collection: 'users' } },
    fx.payload,
  )
  const form = new FormData()
  form.set('data', JSON.stringify({ updatedAt: version.updatedAt, ...data }))
  Object.assign(req, {
    headers: new Headers(),
    routeParams: { id: String(version.id) },
    query: {},
    formData: async () => form,
  })
  return save.handler(req)
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  const original = source()
  const [initial] = await ingestItems(fx.payload, [
    { name: 'original.json', extract: () => original },
  ])
  planId = initial.id
  reordered = {
    ...original,
    LESSONS: [0, 1, 3, 2].map((index, position) => ({
      ...original.LESSONS[index],
      number: position + 1,
    })),
  }
  const retirement = await upload([jsonFile('plan.json', reordered)], {
    ...choices,
    replace: ['1'],
  })
  expect(retirement.rows[0]).toMatchObject({ status: 'replace', retirement: true })
  await retirement.commit()
  expect((await officialPlan()).lessons?.[3]).toMatchObject({ lessonId: ids.lessonId, number: 4 })
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

it('holds retired lessons, unit conflicts, contradictory choices, duplicate IDs and disagreeing sidecars', async () => {
  const presentation = jsonFile('L3.spec.json', spec)
  const examples = [
    {
      files: [jsonFile('L5.spec.json', { ...spec, lessonId: lessonId(5) })],
      rows: [
        {
          status: 'check',
          detail: `Its lesson isn't in this app yet. Upload the lesson plan for this sub-strand first, or in the same upload. Technical details: lesson ID ${lessonId(5)}.`,
        },
      ],
    },
    {
      files: [jsonFile('L3.spec.json', { ...spec, unitId: 'ARES-U-DK702999' })],
      rows: [
        {
          status: 'check',
          detail: expect.stringMatching(
            /^This presentation belongs to a different sub-strand from its lesson plan here\. .*unit ID ARES-U-DK702999/,
          ),
        },
      ],
    },
    {
      files: [presentation],
      picks: { ...choices, destinations: { '1': { plan: planId, lesson: 3 } } },
      rows: [
        {
          status: 'refused',
          detail: expect.stringMatching(
            /^This presentation is for .*Lesson 4.*, not the lesson you chose\.$/,
          ),
        },
      ],
    },
    {
      files: [presentation, jsonFile('L4.spec.json', spec)],
      rows: Array.from({ length: 2 }, () => ({
        status: 'check',
        detail: `Two presentations in this upload have the same lesson ID. Keep one. Technical details: lesson ID ${ids.lessonId}.`,
      })),
    },
    {
      files: [presentation, jsonFile('L03.ids.json', { ...ids, lessonId: lessonId(4) })],
      rows: [
        {
          status: 'check',
          detail: "This presentation and its ID file don't agree. Ask whoever made the files.",
        },
        { status: 'info', kind: 'presentation-ids' },
      ],
    },
  ]
  const before = (await decks()).totalDocs
  for (const { files, picks, rows } of examples) {
    const checked = await upload(files, picks)
    expect(checked.rows).toMatchObject(rows)
    expect(checked.selected.size).toBe(0)
    expect((await checked.commit()).deckVersions).toEqual([])
  }
  expect((await decks()).totalDocs).toBe(before)
})

it('imports on the new lesson number, pairs aids by ID, and keeps the IDs through a renumber and a save', async () => {
  const files = [
    jsonFile('L3.spec.json', spec),
    jsonFile('L12.aids.json', aids),
    jsonFile('L03.ids.json', ids),
    jsonFile('L3.layout.json', {}),
  ]
  const checked = await upload(files)
  expect(checked.rows.map(({ status }) => status)).toEqual(['new', 'new', 'info', 'info'])
  expect(checked.rows[0]).toMatchObject({
    // Matched by its lesson ID, so the sentence asks for no check and the folder is not mentioned.
    sentence: expect.stringMatching(/^Presentation for .*Lesson 4, [^(]*\.$/),
    warnings: expect.arrayContaining([expect.stringContaining('file name says Lesson 3')]),
  })
  await checked.commit()
  const {
    docs: [deck],
  } = await decks()
  expect(deck).toMatchObject({
    lessonNumber: 4,
    substrandId: '3.1',
    lessonKey: `ares:${ids.lessonId}`,
  })
  const version = await storedVersion(relId(deck.officialVersion)!)
  expect(version).toMatchObject({
    spec: ids,
    aidsUnitId: ids.unitId,
    aidsLessonId: ids.lessonId,
    aids: [{ title: 'Handout' }],
  })

  const renumbered = { ...reordered, META: { ...reordered.META, substrand_id: '2.1' } }
  const renumber = await upload([jsonFile('renumbered.json', renumbered)], {
    ...choices,
    replaceAll: true,
  })
  expect(renumber.rows[0].status).toBe('replace')
  await renumber.commit()
  const official = await officialPlan()
  expect(official.meta?.substrand_id).toBe('2.1')
  expect(deckOnPlanVersion(deck, official)?.lessonNumber).toBe(4)
  expect(await readRemovedDocuments(fx.payload, fx.users.siteAdmin)).not.toContainEqual(
    expect.objectContaining({ id: deck.id, collection: 'decks' }),
  )
  expect((await upload(files)).rows[0].status).toBe('unchanged')

  const req = await createLocalReq(
    { user: { ...fx.users.editor, collection: 'users' } },
    fx.payload,
  )
  req.routeParams = { id: String(official.id) }
  req.query = { as: 'pptx' }
  expect((await readablePlanDecks(req)).entries).toMatchObject([
    { deck: { id: deck.id, lessonNumber: 4 }, version: { id: version.id } },
  ])
  const oneliner = 'Compare the two cells.'
  const sendSave = (data: Record<string, unknown>) => saveNew(version, data)
  // Issue 712: the spec's IDs come only from ARES, so a save that changes them is refused.
  for (const changed of [
    { unitId: 'ARES-U-DK702999' },
    { lessonId: lessonId(1) },
    { unitId: 'ARES-U-DK702999', lessonId: lessonId(1) },
  ]) {
    await expect(
      sendSave({ spec: { lesson_oneliner: oneliner, ...changed } }),
    ).rejects.toMatchObject({
      status: 403,
      message: expect.stringMatching(/the (unit|lesson) ID.*only a new file from ARES/),
    })
  }
  // The aids' IDs are never editable: a sent value is ignored and the stored IDs are kept.
  const response = await sendSave({
    spec: { lesson_oneliner: oneliner, ...ids },
    aidsUnitId: 'ARES-U-DK702999',
    aidsLessonId: lessonId(1),
  })
  const result = await response.json()
  expect(response.status, JSON.stringify(result)).toBe(200)
  expect(await storedVersion(result.id)).toMatchObject({
    spec: { ...ids, lesson_oneliner: oneliner },
    aidsUnitId: ids.unitId,
    aidsLessonId: ids.lessonId,
    planLessonTitle: official.lessons?.[3].title,
  })

  const admin = await createLocalReq(
    { user: { ...fx.users.siteAdmin, collection: 'users' } },
    fx.payload,
  )
  const previousHolds = new Set((await listDeletedItems(admin)).map(({ id }) => id))
  await fx.payload.delete({ collection: 'decks', id: deck.id, req: admin })
  const held = (await listDeletedItems(admin)).find(
    ({ id, kind, title }) => !previousHolds.has(id) && kind === 'decks' && title === deck.title,
  )
  expect(held).toBeDefined()

  const nextPlan = await upload(
    [
      jsonFile('renumbered-again.json', {
        ...renumbered,
        META: { ...renumbered.META, substrand_id: '4.1' },
      }),
    ],
    { ...choices, replaceAll: true },
  )
  expect(nextPlan.rows[0].status).toBe('replace')
  await nextPlan.commit()
  const current = await officialPlan()
  expect(current.meta?.substrand_id).toBe('4.1')

  admin.routeParams = { id: held!.id }
  expect((await recentlyDeletedEndpoints[1].handler(admin)).status).toBe(200)
  const {
    docs: [restored],
  } = await decks()
  expect(restored).toMatchObject({ id: deck.id, lessonKey: deck.lessonKey })
  expect(deckOnPlanVersion(restored, current)?.lessonNumber).toBe(4)
  expect(await storedVersion(version.id)).toMatchObject({ spec: ids })
}, 60_000)

// Issue 1201: the presentation the test above restored, which has no document IDs yet.
it('adds document IDs to an unchanged presentation, keeps them on a save, and refuses them elsewhere', async () => {
  const documents = { Presentation: 'ARES-D-DK120101', TeacherNotes: 'ARES-D-DK120102' }
  const documentId = 'ARES-D-DK120103'
  const files = [
    jsonFile('L3.spec.json', { ...spec, documents }),
    jsonFile('L3.aids.json', { ...aids, aids: [{ ...aids.aids[0], documentId }] }),
  ]
  const {
    docs: [deck],
  } = await decks()
  const officialId = relId(deck.officialVersion)!
  const versions = async () =>
    (
      await fx.payload.find({
        collection: 'deck-versions',
        where: { deck: { equals: deck.id } },
        sort: 'id',
        depth: 0,
        pagination: false,
        showHiddenFields: true,
      })
    ).docs
  const before = await versions()

  const adding = await upload(files)
  expect(adding.rows).toMatchObject([
    { status: 'new', detail: expect.stringContaining('Its document IDs are added') },
    { status: 'new' },
  ])
  const written = await adding.commit()
  expect(written.deckVersions).toEqual([officialId])
  // Only the IDs of the imported version: no new version, and a teacher's earlier save has none.
  expect(await versions()).toEqual(
    before.map((version) =>
      version.id === officialId
        ? {
            ...version,
            spec: { ...version.spec, documents: { ...version.spec?.documents, ...documents } },
            aids: version.aids?.map((row) => ({ ...row, documentId })),
          }
        : version,
    ),
  )
  expect((await decks()).docs[0]).toEqual({
    ...deck,
    documents: { ...deck.documents, ...documents },
  })
  expect((await upload(files)).rows.map(({ status }) => status)).toEqual(['unchanged', 'unchanged'])

  const response = await saveNew(await storedVersion(officialId), {
    spec: {
      lesson_oneliner: 'Compare two cells with IDs.',
      documents: { Presentation: 'ARES-D-DK120199' },
    },
    aids: [],
  })
  const result = await response.json()
  expect(response.status, JSON.stringify(result)).toBe(200)
  expect(await storedVersion(result.id)).toMatchObject({
    spec: { lesson_oneliner: 'Compare two cells with IDs.', documents },
    aids: [{ title: 'Handout', documentId }],
  })

  const planDocument = 'ARES-D-DK120104'
  await drizzleOf(fx.payload).execute(sql`
    UPDATE lesson_bundle_versions SET meta_documents_lesson_sequence = ${planDocument}
    WHERE id = ${(await officialPlan()).id}
  `)
  const other = (id: string) =>
    upload([
      jsonFile('L1.spec.json', {
        ...spec,
        lessonId: lessonId(1),
        documents: { Presentation: id },
      }),
    ])
  for (const [id, holder] of [
    [documents.Presentation, 'Presentation'],
    [documents.TeacherNotes, 'TeacherNotes'],
    [documentId, 'Handout'],
    [planDocument, 'LessonSequence'],
  ])
    expect((await other(id)).rows).toMatchObject([
      { status: 'refused', detail: expect.stringContaining(`${id} already belongs to ${holder}`) },
    ])

  // A new presentation has its IDs from the start.
  const fresh = await other('ARES-D-DK120105')
  expect(fresh.rows).toMatchObject([{ status: 'new' }])
  await fresh.commit()
  const added = (await decks()).docs.find(({ id }) => id !== deck.id)!
  expect(added.documents).toMatchObject({ Presentation: 'ARES-D-DK120105' })
  expect(await storedVersion(relId(added.officialVersion)!)).toMatchObject({
    spec: { documents: { Presentation: 'ARES-D-DK120105' } },
  })
}, 60_000)
