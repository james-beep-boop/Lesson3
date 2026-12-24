/**
 * Issue 1215: placing and replacing supporting files by their ARES IDs, over a small in-memory
 * library. `tests/int/documentIdFiles.int.spec.ts` covers the same rules with the real database.
 */
import JSZip from 'jszip'
import type { PayloadRequest } from 'payload'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { commitAresUpload } from '../../src/ingest/aresUpload/commit'
import { readAresUpload } from '../../src/ingest/aresUpload/inputs'
import { placementCounts, placementLine } from '../../src/ingest/aresUpload/reviewGroups'
import { selectedRows } from '../../src/ingest/aresUpload/selection'
import type { UploadChoices, UploadInput } from '../../src/ingest/aresUpload/types'
import { sha256 } from '../../src/ingest/lessonManifest'
import type { SupportingFile } from '../../src/payload-types'
import { aresProperties, officeDocument, pdfDocument, rawPdf } from '../helpers/aresDocument'

const holders = vi.hoisted(() => ({ current: [] as { id: string; deck: number | null }[] }))
vi.mock('../../src/decks/versionIdentity', async (original) => ({
  ...(await original<object>()),
  documentIdHolders: async (_req: unknown, ids: { id: string }[]) =>
    holders.current
      .filter(({ id }) => ids.some((wanted) => wanted.id === id))
      .map((held) => ({ kind: 'Presentation', name: null, file: null, ...held })),
}))

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const PDF = 'application/pdf'
const QC = 'ARES-D-TEST0001'
const NEW = 'ARES-D-TEST0002'
const choices: UploadChoices = { destinations: {}, replace: [], replaceAll: true }

type Stored = Partial<SupportingFile> & { id: number }
let files: Stored[]
let log: string[]
let failCreate: boolean
// ARES may give the same lesson another number later. Lesson 2 here was Lesson 1 in the file name.
const lessons = [
  { number: 1, title: 'Tissues', lessonId: 'ARES-L-TEST0002' },
  { number: 2, title: 'Cells', lessonId: 'ARES-L-TEST0001' },
]

beforeEach(() => {
  files = []
  log = []
  failCreate = false
  holders.current = []
})

const stored = (id: number, fields: Partial<SupportingFile> = {}): Stored => ({
  id,
  title: 'Biology_Cells_L1_QuickCheck.docx',
  kind: 'quick-check',
  mimeType: DOCX,
  contentHash: 'sha256:old',
  documentId: null,
  lessonPlan: 1,
  lessonNumber: 2,
  lessonKey: 'ares:ARES-L-TEST0001',
  filename: `${id}.docx`,
  filesize: 1,
  ...fields,
})

type Test = { in?: unknown[]; equals?: unknown }
function matches(doc: Record<string, unknown>, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([key, test]) => {
    if (key === 'or') return (test as (typeof where)[]).some((part) => matches(doc, part))
    const { in: values, equals } = test as Test
    return values ? values.includes(doc[key]) : doc[key] === equals
  })
}

function request() {
  const plans = [
    { id: 1, title: 'Cells', officialVersion: 1, subjectGrade: 1, aresUnitId: 'ARES-U-TEST0001' },
    { id: 2, title: 'Plants', officialVersion: 2, subjectGrade: 1, aresUnitId: 'ARES-U-TEST0002' },
  ]
  const versions = plans.map(({ id, title, aresUnitId }) => ({
    id,
    meta: {
      subject: 'Biology',
      grade: 10,
      substrand_id: `1.${id}`,
      substrand_name: title,
      filePrefix: `Biology_${title}`,
      unitId: aresUnitId,
    },
    lessons: id === 1 ? lessons : [{ number: 1, title: 'Roots', lessonId: 'ARES-L-TEST0009' }],
  }))
  const collections: Record<string, () => Record<string, unknown>[]> = {
    'lesson-plans': () => plans,
    'lesson-bundle-versions': () => versions,
    'supporting-files': () => files,
  }
  let nextId = 100
  let saved: Stored[] = []
  const payload = {
    secret: 'documents-by-id',
    logger: { error: vi.fn() },
    collections: { 'supporting-files': { config: { upload: { staticDir: '/nonexistent' } } } },
    find: async ({
      collection,
      where,
    }: {
      collection: string
      where: Record<string, unknown>
    }) => ({
      docs: collections[collection]().filter(
        (doc) => collection !== 'supporting-files' || matches(doc, where),
      ),
    }),
    findByID: async ({ collection, id }: { collection: string; id: number }) =>
      collections[collection]().find((doc) => doc.id === id),
    create: async ({ data, file, context }: never) => {
      if (failCreate) throw new Error('disk full')
      const { mimetype, data: bytes } = file as { mimetype: string; data: Buffer }
      const doc = {
        ...(data as object),
        id: nextId++,
        mimeType: mimetype,
        contentHash: `sha256:${sha256(bytes)}`,
        documentId: context['lesson3:supportingDocumentId'],
        lessonKey: lessons.find(
          ({ number }) => number === (data as { lessonNumber: number }).lessonNumber,
        )?.lessonId,
      } as unknown as Stored
      if (doc.lessonKey) doc.lessonKey = `ares:${doc.lessonKey}`
      if (
        files.some(
          (f) => f.documentId === doc.documentId && doc.documentId && f.mimeType === mimetype,
        )
      )
        throw new Error('duplicate key value violates unique constraint')
      files.push(doc)
      log.push(`create ${doc.title}`)
      return doc
    },
    delete: async ({ where, req }: { where: { id: { in: number[] } }; req: PayloadRequest }) => {
      expect(req.transactionID).toBe('tx')
      files = files.filter(({ id }) => !where.id.in.includes(id))
      log.push(`delete ${where.id.in.join(',')}`)
      return { docs: [], errors: [] }
    },
    db: {
      beginTransaction: async () => {
        saved = [...files]
        return 'tx'
      },
      commitTransaction: async () => {},
      rollbackTransaction: async () => {
        files = saved
      },
      sessions: { tx: { db: { execute: async () => ({ rows: [] }) } } },
    },
  }
  return {
    user: { id: 1, collection: 'users', roles: ['siteAdmin'] },
    payload,
  } as unknown as PayloadRequest
}

type Source = [name: string, bytes: Buffer]

async function check(
  sources: Source[],
  { date, ...options }: { date?: string } & Partial<UploadChoices> = {},
) {
  const { inputs, digest } = await readAresUpload(
    sources.map(([name, bytes]) => new File([new Uint8Array(bytes)], name)),
  )
  for (const input of inputs as UploadInput[]) if (date) input.release = { id: `r-${date}`, date }
  const req = request()
  const picked = { ...choices, ...options }
  const run = () => checkAresUpload(req, inputs, digest, picked)
  const checked = await run()
  const { rows } = checked.report
  return {
    rows,
    commit: () => commitAresUpload(checked, selectedRows(rows, picked), run),
  }
}

const word = (
  properties: Partial<Record<string, string>> & { documentId: string },
  text?: string,
) => officeDocument(aresProperties(properties), text)
const pdf = (properties: Partial<Record<string, string>> & { documentId: string }, text?: string) =>
  pdfDocument(aresProperties(properties), text)

describe('placing by ID', () => {
  it.each([
    ['QuickCheck', 'quick-check'],
    ['QuickCheckAnswerKey', 'answer-key'],
    ['StudentMaterials', 'student-materials'],
    ['MaterialsTeacherKey', 'materials-teacher-key'],
    ['AssessmentMaterials', 'assessment-materials'],
  ])('stores %s as %s, as Word and as PDF, whatever the names', async (kind, stored) => {
    const { rows, commit } = await check([
      ['Physics_Waves_L9_AnswerKey.docx', await word({ documentId: QC, kind })],
      ['renamed.pdf', await pdf({ documentId: QC, kind })],
    ])
    expect(rows).toMatchObject([
      { kind: 'supporting-file', status: 'new', placedBy: 'id' },
      { kind: 'supporting-file', status: 'new', placedBy: 'id' },
    ])
    await commit()
    const lessonNumber = kind.startsWith('Quick') ? 2 : null
    expect(files).toMatchObject([
      { documentId: QC, kind: stored, lessonPlan: 1, lessonNumber, mimeType: DOCX },
      { documentId: QC, kind: stored, lessonPlan: 1, lessonNumber, mimeType: PDF },
    ])
  })

  it('gives a file the extension its contents need', async () => {
    const { commit } = await check([['check.bin', await word({ documentId: QC })]])
    await commit()
    expect(files[0].title).toBe('check.bin.docx')
  })

  it.each([
    [
      'an unknown unit',
      { unitId: 'ARES-U-TEST0008', lessonId: 'ARES-L-TEST0008' },
      "sub-strand isn't in this app",
    ],
    ['an unknown lesson', { lessonId: 'ARES-L-TEST0008' }, "lesson isn't in this app"],
    ['a lesson of another unit', { lessonId: 'ARES-L-TEST0009' }, 'different sub-strand'],
    ['a missing lesson', { lessonId: undefined }, 'QuickCheck needs a lessonId'],
    ['a missing quiz', { quizId: undefined }, 'QuickCheck needs a quizId'],
    ['a later version', { docPropsVersion: '2' }, 'docPropsVersion'],
  ])('checks %s, and never uses the name', async (_name, properties, detail) => {
    const given = Object.fromEntries(
      Object.entries(aresProperties({ documentId: QC, ...properties })).filter(([, v]) => v),
    )
    const { rows, commit } = await check([
      ['Biology_Cells_L1_StudentMaterials.docx', await officeDocument(given)],
    ])
    expect(rows).toMatchObject([{ status: 'check', detail: expect.stringContaining(detail) }])
    await commit()
    expect(files).toEqual([])
  })

  it.each([
    ['LessonSequence', 'makes this document itself'],
    ['CompactTeacherGuide', 'makes this document itself'],
    ['Presentation', 'makes this document itself'],
    ['TeacherNotes', 'makes this document itself'],
    ['Handout', 'makes this document itself'],
    ['ReferenceFigures', 'makes this document itself'],
    ['PracticalWorksheet', 'does not keep'],
    ['PrePostQuestionBooklet', 'does not keep'],
    ['PrePostAnswerSheet', 'does not keep'],
    ['PrePostTeacherGuide', 'does not keep'],
    ['PrePostCaptureSheet', 'does not keep'],
    ['CFUSheet', 'does not keep'],
  ])('reports %s and does not store it', async (kind, text) => {
    const forLesson = !/^(PrePost|CFU|Lesson|Compact)/.test(kind)
    const { rows } = await check([
      [
        'Biology_Cells_L1_StudentMaterials.docx',
        await word({
          documentId: QC,
          kind,
          ...(forLesson ? { lessonId: 'ARES-L-TEST0001' } : {}),
        }),
      ],
    ])
    expect(rows).toMatchObject([{ status: 'info', sentence: expect.stringContaining(text) }])
    expect(rows[0].placedBy).toBeUndefined()
  })
})

describe('replacing by ID', () => {
  const own = { documentId: QC, aresReleaseDate: '2026-12-20' }

  it('does nothing for the same bytes', async () => {
    const bytes = await word({ documentId: QC })
    files = [stored(1, { ...own, contentHash: `sha256:${sha256(bytes)}` })]
    const { rows } = await check([['a.docx', bytes]])
    expect(rows).toMatchObject([{ status: 'unchanged' }])
  })

  it('adds the same bytes again when the stored copy lost its lesson', async () => {
    const bytes = await word({ documentId: QC })
    files = [stored(1, { ...own, contentHash: `sha256:${sha256(bytes)}`, lessonNumber: null })]
    const { rows, commit } = await check([['a.docx', bytes]])
    expect(rows).toMatchObject([{ status: 'replace' }])
    await commit()
    expect(files).toMatchObject([{ id: 100, lessonNumber: 2 }])
  })

  it('replaces a changed file in the same transaction, the old one first', async () => {
    files = [stored(1, own)]
    const { rows, commit } = await check([['a.docx', await word({ documentId: QC })]])
    expect(rows).toMatchObject([
      { status: 'replace', detail: expect.stringContaining('“Biology_Cells_L1_QuickCheck.docx”') },
    ])
    await commit()
    expect(log).toEqual(['delete 1', 'create a.docx'])
    expect(files).toMatchObject([{ id: 100, documentId: QC }])
  })

  it('keeps the old file when the import fails', async () => {
    files = [stored(1, own)]
    const { commit } = await check([['a.docx', await word({ documentId: QC })]])
    failCreate = true
    await expect(commit()).rejects.toThrow('disk full')
    expect(files).toMatchObject([{ id: 1 }])
  })

  it('keeps the old file when the reader keeps the copies here', async () => {
    files = [stored(1, own)]
    const { commit } = await check([['a.docx', await word({ documentId: QC })]], {
      replaceAll: false,
    })
    await commit()
    expect(files).toMatchObject([{ id: 1 }])
  })

  it('adds a PDF beside its Word file', async () => {
    files = [stored(1, own)]
    const { rows, commit } = await check([['a.pdf', await pdf({ documentId: QC })]])
    expect(rows).toMatchObject([{ status: 'new' }])
    await commit()
    expect(files.map(({ mimeType }) => mimeType)).toEqual([DOCX, PDF])
  })

  it('keeps a newer release by default, and replaces it when ticked', async () => {
    files = [stored(1, own)]
    const source: Source = ['a.docx', await word({ documentId: QC })]
    const older = await check([source], { date: '2026-12-01' })
    expect(older.rows).toMatchObject([
      {
        status: 'replace',
        individual: true,
        olderRelease: true,
        detail: expect.stringContaining('older ARES release'),
      },
    ])
    await older.commit()
    expect(files).toMatchObject([{ id: 1 }])
    const ticked = await check([source], { date: '2026-12-01', replace: [older.rows[0].id] })
    await ticked.commit()
    expect(files).toMatchObject([{ id: 100 }])
    const newer = await check([['b.docx', await word({ documentId: QC }, 'b')]], {
      date: '2026-12-24',
    })
    expect(newer.rows[0].individual).toBeUndefined()
  })
})

describe('replacesDocumentId', () => {
  const next = { documentId: NEW, replacesDocumentId: QC }

  it('replaces every stored format of the old document', async () => {
    files = [
      stored(1, { documentId: QC }),
      stored(2, { documentId: QC, mimeType: PDF, title: 'old.pdf' }),
      stored(3, {
        documentId: 'ARES-D-TEST0003',
        lessonNumber: 1,
        lessonKey: 'ares:ARES-L-TEST0002',
      }),
    ]
    const { rows, commit } = await check([
      ['new.docx', await word(next)],
      ['new.pdf', await pdf(next)],
    ])
    expect(rows).toMatchObject([
      { status: 'replace', detail: expect.stringContaining('“old.pdf”') },
      { status: 'replace', detail: expect.stringContaining('“old.pdf”') },
    ])
    await commit()
    expect(log).toEqual(['delete 1,2', 'create new.docx', 'create new.pdf'])
    expect(files.map(({ documentId }) => documentId)).toEqual(['ARES-D-TEST0003', NEW, NEW])
  })

  it.each([
    ['another kind', { kind: 'answer-key' as const }],
    ['another plan', { lessonPlan: 2 }],
  ])('checks an old document of %s', async (_name, fields) => {
    files = [stored(1, { documentId: QC, ...fields })]
    const { rows } = await check([['new.docx', await word(next)]])
    expect(rows).toMatchObject([
      { status: 'check', detail: expect.stringContaining('another kind or sub-strand') },
    ])
  })

  it('checks an old document that is a presentation', async () => {
    holders.current = [{ id: QC, deck: 4 }]
    const { rows } = await check([['new.docx', await word(next)]])
    expect(rows).toMatchObject([{ status: 'check' }])
  })
})

describe('conflicts', () => {
  it.each([
    ['another kind', { kind: 'answer-key' as const }],
    ['another plan', { lessonPlan: 2 }],
    ['another lesson', { lessonNumber: 1, lessonKey: 'ares:ARES-L-TEST0002' }],
    ['the whole unit', { lessonNumber: null, lessonKey: null }],
  ])('checks an ID already stored for %s, in either format', async (_name, fields) => {
    files = [stored(1, { documentId: QC, ...fields })]
    const { rows } = await check([
      ['a.docx', await word({ documentId: QC })],
      ['a.pdf', await pdf({ documentId: QC })],
    ])
    expect(rows.map(({ status }) => status)).toEqual(['check', 'check'])
  })

  it.each([
    ['a lesson plan', null],
    ['a presentation', 7],
  ])('checks an ID that %s uses', async (_name, deck) => {
    holders.current = [{ id: QC, deck }]
    const { rows } = await check([['a.docx', await word({ documentId: QC })]])
    expect(rows).toMatchObject([
      { status: 'check', detail: expect.stringContaining('already uses this file') },
    ])
  })

  it.each([
    ['a lesson plan', { META: { documents: { LessonSequence: QC } } }],
    ['a presentation', { documents: { Presentation: QC } }],
    ['a handout', { aids: [{ documentId: QC }] }],
  ])(
    'checks an ID that %s in the same upload has, and adds the other files',
    async (_name, json) => {
      const { rows, commit } = await check([
        ['a.docx', await word({ documentId: QC })],
        ['b.docx', await word({ documentId: NEW, kind: 'StudentMaterials' })],
        ['lesson.json', Buffer.from(JSON.stringify(json))],
      ])
      expect(rows.slice(0, 2)).toMatchObject([
        { status: 'check', detail: expect.stringContaining('already uses this file') },
        { status: 'new' },
      ])
      await commit()
      expect(files).toMatchObject([{ documentId: NEW }])
    },
  )

  it.each([
    ['a lesson plan document', 'LessonSequence', DOCX],
    ['a presentation document', 'TeacherNotes', PDF],
    ['a kind that is not kept', 'CFUSheet', PDF],
  ])('checks an ID that %s in the same upload has too', async (_name, kind, type) => {
    const forLesson = kind === 'TeacherNotes' ? { lessonId: 'ARES-L-TEST0001' } : {}
    const properties = { documentId: QC, kind, ...forLesson }
    files = [stored(1, { documentId: QC })]
    const { rows, commit } = await check([
      ['quick.docx', await word({ documentId: QC })],
      ['made here', await (type === DOCX ? word : pdf)(properties, 'x')],
      ['b.docx', await word({ documentId: NEW, kind: 'StudentMaterials' })],
    ])
    expect(rows).toMatchObject([
      { status: 'check', detail: expect.stringContaining('have the same document ID') },
      { status: 'info', notKept: true },
      { status: 'new' },
    ])
    await commit()
    expect(files.map(({ documentId }) => documentId)).toEqual([QC, NEW])
    expect(files[0].id).toBe(1)
  })

  it('checks a Word file and its PDF that are for different quizzes', async () => {
    files = [stored(1, { documentId: QC })]
    const { rows, commit } = await check([
      ['a.docx', await word({ documentId: QC })],
      ['a.pdf', await pdf({ documentId: QC, quizId: 'ARES-Q-TEST0002' })],
    ])
    expect(rows.map(({ status }) => status)).toEqual(['check', 'check'])
    await commit()
    expect(files.map(({ id }) => id)).toEqual([1])
  })

  it('checks a Word file and its PDF that replace different documents', async () => {
    const third = 'ARES-D-TEST0003'
    files = [
      stored(1, { documentId: QC }),
      stored(2, { documentId: third, lessonNumber: 1, lessonKey: 'ares:ARES-L-TEST0002' }),
    ]
    const { rows, commit } = await check([
      ['new.docx', await word({ documentId: NEW, replacesDocumentId: QC })],
      ['new.pdf', await pdf({ documentId: NEW, replacesDocumentId: third })],
    ])
    expect(rows.map(({ status }) => status)).toEqual(['check', 'check'])
    await commit()
    expect(files.map(({ id }) => id)).toEqual([1, 2])
  })

  it('stops when an ID is taken during the import', async () => {
    files = [stored(1, { documentId: QC })]
    const { rows, commit } = await check([['a.docx', await word({ documentId: QC })]])
    expect(rows).toMatchObject([{ status: 'replace' }])
    holders.current = [{ id: QC, deck: null }]
    await expect(commit()).rejects.toThrow()
    expect(files).toMatchObject([{ id: 1 }])
  })

  it('checks two different files with one ID and type, and another document at the place', async () => {
    const two = await check([
      ['a.docx', await word({ documentId: QC }, 'one')],
      ['b.docx', await word({ documentId: QC }, 'two')],
    ])
    expect(two.rows.map(({ status }) => status)).toEqual(['check', 'check'])
    files = [stored(1, { documentId: NEW })]
    const other = await check([['a.docx', await word({ documentId: QC })]])
    expect(other.rows).toMatchObject([
      { status: 'check', detail: expect.stringContaining('different ARES document') },
    ])
  })
})

describe('files stored without IDs', () => {
  const legacy = [
    stored(1, { lessonKey: null }),
    stored(2, { title: 'Biology_Cells_L7_QuickCheck.docx' }),
  ]
  const others = [
    stored(3, { title: 'My own quiz.docx' }),
    stored(4, { title: 'Biology_Cells_L1_QuickCheck.pdf', mimeType: PDF }),
    stored(5, { title: 'Biology_Cells_L1_AnswerKey.docx' }),
    stored(6, { lessonNumber: 1, lessonKey: 'ares:ARES-L-TEST0002' }),
    stored(7, { lessonPlan: 2 }),
  ]

  it('replaces only the ARES copies of this place and type, and lists each', async () => {
    files = [...legacy, ...others]
    const { rows, commit } = await check([['a.docx', await word({ documentId: QC })]])
    expect(rows).toMatchObject([
      {
        status: 'replace',
        detail:
          'Replaces “Biology_Cells_L1_QuickCheck.docx” and “Biology_Cells_L7_QuickCheck.docx”, which move to Recently deleted.',
      },
    ])
    await commit()
    expect(files.map(({ id }) => id)).toEqual([3, 4, 5, 6, 7, 100])
  })

  const quizList = {
    quizSchemaVersion: 1,
    meta: {
      unitId: 'ARES-U-TEST0001',
      subject: 'Biology',
      grade: 10,
      substrandId: '1.1',
      substrandName: 'Cells',
      filePrefix: 'Biology_Cells',
    },
    lessons: [{ lessonId: 'ARES-L-TEST0001', number: 1, title: 'Cells' }],
  }
  const list: Source = ['Biology_Cells_quiz.json', Buffer.from(JSON.stringify(quizList))]
  const unnamed = async (): Promise<Source> => [
    'Biology_Cells_L1_QuickCheck.docx',
    await officeDocument(undefined, 'older'),
  ]

  it('refuses an older file without an ID once the place has one', async () => {
    files = [stored(1, { documentId: QC, title: 'x.docx' })]
    const { rows } = await check([await unnamed(), list])
    expect(rows[0]).toMatchObject({
      status: 'refused',
      detail: expect.stringContaining('A newer copy'),
    })
    // It was not placed, so the report does not count it.
    expect(placementCounts(rows)).toEqual({ byId: 0, byName: 0 })
    // Another type of the same document is still welcome.
    files = [stored(1, { documentId: QC, mimeType: PDF })]
    expect((await check([await unnamed(), list])).rows[0]).toMatchObject({ status: 'new' })
  })

  it('refuses it beside the newer file in one upload too', async () => {
    const { rows } = await check([
      await unnamed(),
      list,
      ['a.docx', await word({ documentId: QC })],
    ])
    expect(rows.map(({ status }) => status)).toEqual(['refused', 'info', 'new'])
    expect(placementCounts(rows)).toEqual({ byId: 1, byName: 0 })
  })

  it('counts what was placed by ID and by name', async () => {
    const { rows } = await check([
      await unnamed(),
      list,
      ['Biology_Cells_StudentMaterials.docx', await officeDocument(undefined, 'whole unit')],
      ['a.pdf', await pdf({ documentId: QC })],
      ['worksheet.pdf', await pdf({ documentId: NEW, kind: 'CFUSheet' })],
    ])
    expect(rows.map(({ placedBy }) => placedBy)).toEqual([
      'quiz list',
      undefined,
      'file name',
      'id',
      undefined,
    ])
    expect(placementCounts(rows)).toEqual({ byId: 1, byName: 2 })
    expect(placementLine(placementCounts(rows))).toBe(
      'Placed by document or lesson ID: 1 file. Placed by file name, quiz list or title: 2 files.',
    )
  })
})

it('adds the good files beside a package that Payload would refuse', async () => {
  const zip = await JSZip.loadAsync(await word({ documentId: QC }))
  zip.file('[Content_Types].xml', '<Types/>')
  files = [stored(1, { documentId: QC })]
  const { rows, commit } = await check([
    ['damaged.docx', await zip.generateAsync({ type: 'nodebuffer' })],
    ['good.docx', await word({ documentId: NEW, kind: 'StudentMaterials' })],
  ])
  expect(rows).toMatchObject([
    { status: 'check', detail: expect.stringContaining('damaged') },
    { status: 'new' },
  ])
  await commit()
  expect(files).toMatchObject([{ id: 1 }, { documentId: NEW }])
})

it('checks the good files of an upload that also has bad ones', async () => {
  const { rows } = await check([
    ['bad.docx', await officeDocument('<Properties>')],
    // Its cross-reference table says it has far more rows than the file holds.
    [
      'Biology_Cells_AssessmentMaterials.pdf',
      rawPdf({ info: '<< /documentId (x) >>', table: '/Size 900000000 /W [1 2 1]' }),
    ],
    ['Biology_Cells_StudentMaterials.pdf', Buffer.from('%PDF-1.4 as before')],
    ['a.docx', await word({ documentId: QC })],
  ])
  expect(rows.map(({ status }) => status)).toEqual(['check', 'check', 'new', 'new'])
})
