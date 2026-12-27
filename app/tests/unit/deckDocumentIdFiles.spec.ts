/**
 * Issue 1212: the document IDs inside the PowerPoint file, the teacher notes and each handout, written
 * by Mark's builders. Which files an upload accepts is pinned in `deckDocumentIds.spec.ts`.
 */
import { createHash } from 'node:crypto'

import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import type { PayloadRequest } from 'payload'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { buildDeckWithReport } from '../../src/decks'
import { buildAidsZip } from '../../src/decks/buildAids'
import { deckArtifactKeys, storedDeckInputs } from '../../src/decks/renderVersion'
import { deckDocumentIds, withoutDeckIds, withoutDocumentIds } from '../../src/decks/spec'
import { storeDeckAids, storeDeckSpec } from '../../src/decks/storage'
import { stampPdfIdentity } from '../../src/generator/pdfIdentity'
import { pdfInfo } from '../helpers/pdfInfo'
import { pilotV2, pilotV2Plan, stubArt } from '../helpers/pilotV2Fixture'

type Json = Record<string, unknown>
const plan = pilotV2Plan()
const { unitId, lessonId } = pilotV2[1].ids
const documents = {
  Presentation: 'ARES-D-00000001',
  TeacherNotes: 'ARES-D-00000002',
  ReferenceFigures: 'ARES-D-00000003',
}
const HANDOUTS = ['ARES-D-0000000A', 'ARES-D-0000000B']
const plainSpec = pilotV2[1].spec as Json
// Two handouts that only their IDs tell apart: the same kind, title and words.
const [handout] = pilotV2[1].aids.aids
const plainAids: Json = { unitId, lessonId, aids: [handout, handout] }
const spec: Json = { ...plainSpec, documents }
const aids: Json = {
  ...plainAids,
  aids: HANDOUTS.map((documentId) => ({ ...handout, documentId })),
}

const date = new Date('2026-03-04T05:06:08Z')
let art: Map<string, Buffer>
beforeAll(async () => {
  art = await stubArt(plainSpec)
})

async function pptxOf(raw: Json, data = plan) {
  const { pptx, report } = await buildDeckWithReport(raw, data, 1, art)
  expect(report.errors).toEqual([])
  return pptx!
}
const aidsOf = (raw: Json, handouts: Json, data: typeof plan = plan) =>
  buildAidsZip(raw, data, 1, handouts, date)

/** Each Word file of a teacher aids ZIP, in name order: the handouts, then the teacher notes. */
async function wordFiles(zip: Buffer) {
  const files = Object.values((await JSZip.loadAsync(zip)).files)
  return Promise.all(files.map((file) => file.async('nodebuffer')))
}

/** The custom properties and Keywords an Office file carries. */
async function identityOf(office: Buffer) {
  const zip = await JSZip.loadAsync(office)
  const custom = (await zip.file('docProps/custom.xml')?.async('string')) ?? ''
  const core = await zip.file('docProps/core.xml')!.async('string')
  const properties = custom.matchAll(/name="([^"]+)"[^>]*>\s*<vt:lpwstr>([^<]*)<\/vt:lpwstr>/g)
  return {
    ...Object.fromEntries([...properties].map(([, name, value]) => [name, value])),
    Keywords: /<cp:keywords>([^<]*)</.exec(core)?.[1],
  }
}
const identity = (documentId: string, kind: string) => ({
  documentId,
  kind,
  unitId,
  lessonId,
  docPropsVersion: '1',
  Keywords: `${documentId} ${unitId} ${lessonId}`,
})
const aidsIdentities = [
  ...HANDOUTS.map((id) => identity(id, 'Handout')),
  identity(documents.TeacherNotes, 'TeacherNotes'),
]

it('writes the IDs into every file, and the same bytes each time', async () => {
  const [pptx, pptxAgain, zip, zipAgain] = await Promise.all([
    pptxOf(spec),
    pptxOf(spec),
    aidsOf(spec, aids),
    aidsOf(spec, aids),
  ])
  expect(await identityOf(pptx)).toEqual(identity(documents.Presentation, 'Presentation'))
  expect(await Promise.all((await wordFiles(zip)).map(identityOf))).toEqual(aidsIdentities)
  expect(pptxAgain.equals(pptx)).toBe(true)
  expect(zipAgain.equals(zip)).toBe(true)

  // The PDF gets them from the PowerPoint file, as `pptxToPdf` does after the conversion.
  const converted = await PDFDocument.create({ updateMetadata: false })
  converted.addPage()
  converted.setKeywords([`${unitId} ${lessonId}`])
  const pdf = await stampPdfIdentity(Buffer.from(await converted.save()), pptx)
  expect(await pdfInfo(pdf)).toMatchObject(identity(documents.Presentation, 'Presentation'))
}, 60_000)

it('takes the unit and lesson IDs from the lesson plan when the files leave them out', async () => {
  const [bareSpec, bareAids] = [{ ...withoutDeckIds(spec), documents }, { aids: aids.aids }]
  expect(bareSpec).not.toHaveProperty('lessonId')
  const [pptx, zip] = await Promise.all([pptxOf(bareSpec), aidsOf(bareSpec, bareAids)])
  expect(await identityOf(pptx)).toEqual(identity(documents.Presentation, 'Presentation'))
  expect(await Promise.all((await wordFiles(zip)).map(identityOf))).toEqual(aidsIdentities)
}, 60_000)

it('takes them from the spec or the aids for an older lesson plan without IDs', async () => {
  const older = structuredClone(plan)
  delete (older.META as Partial<typeof older.META>).unitId
  for (const lesson of older.LESSONS) delete (lesson as Partial<typeof lesson>).lessonId
  const bareSpec = { ...withoutDeckIds(spec), documents }
  for (const zip of await Promise.all([
    aidsOf(spec, { aids: aids.aids }, older),
    aidsOf(bareSpec, aids, older),
  ]))
    expect(await Promise.all((await wordFiles(zip)).map(identityOf))).toEqual(aidsIdentities)
}, 60_000)

it('stops when the spec and the aids name different lessons', async () => {
  for (const raw of [spec, { ...withoutDeckIds(spec), documents }])
    await expect(aidsOf(raw, { ...aids, lessonId: 'ARES-L-00000000' })).rejects.toThrow(
      'the aids are of lesson ARES-L-00000000',
    )
}, 60_000)

it('writes no document ID into the files of a presentation without them', async () => {
  const [pptx, zip, zipAgain] = await Promise.all([
    pptxOf(plainSpec),
    aidsOf(plainSpec, plainAids),
    aidsOf(plainSpec, plainAids),
  ])
  expect(await identityOf(pptx)).toEqual({ Keywords: `${unitId} ${lessonId}` })
  expect((await JSZip.loadAsync(pptx)).file('docProps/custom.xml')).toBeNull()
  const files = await wordFiles(zip)
  expect(files).toHaveLength(3)
  for (const file of files) {
    expect(await identityOf(file)).toEqual({ Keywords: undefined })
    // The builder names the credits links itself, so the same words give the same bytes.
    const rels = await (
      await JSZip.loadAsync(file)
    )
      .file('word/_rels/footer1.xml.rels')!
      .async('string')
    expect(rels).toMatch(/Id="rIdH1"/)
  }
  expect(zipAgain.equals(zip)).toBe(true)
}, 60_000)

// The pilot's handouts from the finished builder (issue 1283), ZIP headers included, recorded again for
// the credits of 24 December (issue 1284).
it('matches the recorded bytes of teacher aids without document IDs', async () => {
  const zip = await JSZip.loadAsync(await aidsOf(plainSpec, pilotV2[1].aids))
  const hashes: Record<string, string> = {}
  for (const file of Object.values(zip.files))
    hashes[file.name] = createHash('sha256')
      .update(await file.async('nodebuffer'))
      .digest('hex')
  expect(hashes).toEqual({
    'Lesson1_01_observation_sheet_Mushroom_and_maize_observation_table.docx':
      '74c92db478fed0436faa39bd66b31e070f7f8e6bb319c236c934d750138a8ba4',
    'Lesson1_02_reference_sheet_Autotrophic_and_heterotrophic_nutrition.docx':
      '648fb27391606c81c93869fd7db7b93509bb1abca43fb2a43dd83e99a1f684b6',
    'Lesson1_03_blank_task_Two_notes_for_the_Driving_Question_Board.docx':
      'b770eb1b97451cd5b6aa083da78c3daf85fbdf9e861c9299a3e8a7c63183f449',
    'Lesson1_04_other_handout_Question_cluster_strips_and_shared_evide.docx':
      'b6fe98a090f95e801680bf6983ca0f506ecb4f0e0464b857701b157784f80231',
    'Lesson1_TeacherNotes.docx': 'e26318a5776fb8fec1476bc6b52c5e31c22cd8ca1bf9dd2936e4128d4b28e58a',
  })
}, 60_000)

describe('a stored presentation', () => {
  /** The inputs of its files, and the warnings logged. */
  async function inputs(storedSpec: Json, storedAids?: Json) {
    const warn = vi.fn()
    const version = {
      id: 8,
      spec: storeDeckSpec(storedSpec),
      ...(storedAids ? storeDeckAids(storedAids) : { aids: [] }),
    }
    const payload = { findByID: async () => version, logger: { warn } }
    const read = await storedDeckInputs({ payload } as unknown as PayloadRequest, 8)
    return { ...read, warn }
  }

  it('keeps its IDs when they are complete, with or without teacher aids', async () => {
    const { ReferenceFigures: _, ...noFigures } = documents
    for (const [storedSpec, storedAids] of [
      [spec, aids],
      [spec],
      [{ ...plainSpec, documents: noFigures }, aids],
      [plainSpec, plainAids],
    ] as [Json, Json?][]) {
      const read = await inputs(storedSpec, storedAids)
      expect(deckDocumentIds(read.spec, read.aids)).toEqual(deckDocumentIds(storedSpec, storedAids))
      if (storedAids) expect(read.aids).toMatchObject({ unitId, lessonId })
      else expect(read.aids).toEqual({ aids: [] })
      expect(read.warn).not.toHaveBeenCalled()
    }
  })

  it.each<[name: string, storedAids?: Json]>([
    ['no handout file'],
    ['an empty handout list', { aids: [] }],
    [
      'an empty handout list with a reason',
      { unitId, lessonId, aids: [], no_aid_reason: 'Students write in their books.' },
    ],
  ])('with %s still gets its teacher notes, with their ID (issue 1315)', async (_, storedAids) => {
    const read = await inputs(spec, storedAids)
    expect(read.warn).not.toHaveBeenCalled()
    const zip = await aidsOf(read.spec, read.aids)
    expect(Object.keys((await JSZip.loadAsync(zip)).files)).toEqual(['Lesson1_TeacherNotes.docx'])
    const [notes] = await wordFiles(zip)
    expect(await identityOf(notes!)).toEqual(identity(documents.TeacherNotes, 'TeacherNotes'))
    const xml = await (await JSZip.loadAsync(notes!)).file('word/document.xml')!.async('string')
    expect(xml).toContain('Teacher notes')
    expect(xml).not.toContain('Handouts for this lesson')
  })

  const { Presentation, TeacherNotes } = documents
  it.each<[name: string, storedSpec: Json, storedAids: Json, missing: string[]]>([
    [
      'the presentation',
      { ...plainSpec, documents: { TeacherNotes } },
      aids,
      ['documents.Presentation'],
    ],
    [
      'the teacher notes',
      { ...plainSpec, documents: { Presentation } },
      aids,
      ['documents.TeacherNotes'],
    ],
    [
      'one handout',
      spec,
      { ...aids, aids: [(aids.aids as Json[])[0], handout] },
      ['aids[1].documentId'],
    ],
    ['every handout', spec, plainAids, ['aids[0].documentId', 'aids[1].documentId']],
    [
      'everything but the handouts',
      plainSpec,
      aids,
      ['documents.Presentation', 'documents.TeacherNotes'],
    ],
  ])(
    'without the ID of %s gets files without document IDs, and a warning',
    async (_, storedSpec, storedAids, missing) => {
      const { warn, ...read } = await inputs(storedSpec, storedAids)
      // The inputs of the same presentation without IDs, so its files and their cache names too.
      const without = await inputs(plainSpec, plainAids)
      expect(read).toEqual({ spec: without.spec, aids: without.aids })
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        { versionId: 8, missing },
        expect.stringContaining('without document IDs'),
      )
      // Mark's builders stop on them as they are stored.
      const [{ report }, aidsError] = await Promise.all([
        buildDeckWithReport(storedSpec, plan, 1, art),
        aidsOf(storedSpec, storedAids).then(() => '', String),
      ])
      expect([...report.errors, aidsError].join('\n')).toMatch(
        /is missing or malformed|the spec has no documents/,
      )
    },
    60_000,
  )

  it('builds every file from those inputs', async () => {
    const read = await inputs(spec, plainAids)
    const [pptx, zip] = await Promise.all([pptxOf(read.spec), aidsOf(read.spec, read.aids)])
    for (const file of [pptx, ...(await wordFiles(zip))])
      expect(await identityOf(file)).not.toHaveProperty('documentId')
  }, 60_000)
})

it('caches the files of incomplete IDs under the name of those without IDs', () => {
  const key = (raw: Json) =>
    deckArtifactKeys({
      versionId: 3,
      planVersionId: 7,
      lessonNumber: 1,
      pictures: [],
      documents: raw.documents,
    })
  expect(key(withoutDocumentIds(spec))).toEqual(key(plainSpec))
  expect(key(spec)).not.toEqual(key(plainSpec))
})
