import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { validatePlanContent } from '../../src/ingest'
import type { PlanDestination } from '../../src/ingest/aresUpload/types'
import {
  INSTALLED,
  materialKey,
  newestMaterials,
  withoutRetired,
  type Material,
  type MaterialKind,
} from '../../src/ingest/schoolSetup/plan'
import { reviewTeachingMaterials } from '../../src/ingest/schoolSetup/review'
import {
  chooseSources,
  incomingSources,
  inspectSetupSource,
} from '../../src/ingest/schoolSetup/sources'
import { PRODUCT_NAME } from '../../src/lib/productName'
import { teachingMaterialsProgress } from '../../src/lib/setupProgress'
import { aresProperties, pdfDocument } from '../helpers/aresDocument'
import { setupReleaseFixture, setupZipFixture } from '../helpers/setupZip'

const plan: PlanDestination = {
  id: 1,
  official: 1,
  subjectGrade: 1,
  subject: 'Chemistry',
  grade: 10,
  title: 'Acids',
  substrandId: '1.1',
  prefix: 'Chemistry_Acids',
  outputDir: 'Chemistry',
  unitId: 'unit-1',
  lessonIds: ['lesson-1', 'lesson-2'],
  lessons: [
    { number: 1, title: 'Acids' },
    { number: 2, title: 'Bases' },
  ],
}

it.each(['plan', 'deck', 'picture', 'document'] as const)(
  'keeps the installed %s on equal dates',
  (kind: MaterialKind) => {
    const item: Material = {
      match: { kind, plan, lesson: 1, name: 'fixture' },
      source: INSTALLED,
      date: '2026-12-01',
    }
    const zip = { ...item, source: 'zip' }
    for (const copies of [
      [item, zip],
      [zip, item],
    ]) {
      expect(newestMaterials(copies).get(materialKey(item.match))).toBe(item)
    }
    expect(
      newestMaterials([item, { ...zip, date: '2026-12-02' }]).get(materialKey(item.match))?.source,
    ).toBe('zip')
  },
)

it('chooses a newer partial phone release, reads file dates and keeps a broken ZIP visible', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'setup-sources-'))
  const seed = setupReleaseFixture()
  seed.plan.META.subject = 'Chemistry'
  validatePlanContent(seed.plan)
  try {
    await writeFile(
      join(dir, 'server.zip'),
      await setupZipFixture(
        [
          { path: 'plan.json', data: seed.plan, kind: 'lesson-plan' },
          { path: 'L01.spec.json', data: seed[1].spec, kind: 'lesson-deck' },
          { path: 'L09.spec.json', data: seed[9].spec, kind: 'lesson-deck' },
        ],
        '2026-11-27',
      ),
    )
    await writeFile(
      join(dir, 'phone.zip'),
      await setupZipFixture(
        [{ path: 'L09.spec.json', data: seed[9].spec, kind: 'lesson-deck' }],
        '2026-12-01',
        false,
      ),
    )
    await writeFile(join(dir, 'broken.zip'), 'not a ZIP')
    const sources = await incomingSources(dir)
    const req = {
      user: { id: 1, collection: 'users', roles: ['siteAdmin'] },
      payload: {
        find: vi.fn(async () => ({ docs: [] })),
        db: { drizzle: { execute: async () => ({ rows: [] }) } },
        secret: 'setup-spec',
      },
    } as unknown as PayloadRequest
    const review = await reviewTeachingMaterials(req, sources)
    const phone = review.summary.sources.find(({ label }) => label === 'phone.zip')!
    const server = review.summary.sources.find(({ label }) => label === 'server.zip')!
    expect(phone, JSON.stringify(review.summary)).toMatchObject({
      date: '2026-12-01',
      guessed: true,
      counts: { plan: 0, deck: 1 },
      subjects: ['Chemistry'],
    })
    expect(review.summary.sources.find(({ label }) => label === 'broken.zip')?.error).toMatch(
      /couldn't be read/,
    )
    expect(review.summary.groups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: server.id, kind: 'plan', count: 1 }),
        expect.objectContaining({ source: server.id, kind: 'deck', count: 1 }),
        expect.objectContaining({ source: phone.id, kind: 'deck', count: 1 }),
      ]),
    )
    expect(review.selectedRows.size).toBe(3)
    expect(review.summary.missing).toEqual([])
    const serverOnly = await reviewTeachingMaterials(req, sources, [server.id])
    expect(serverOnly.summary.groups.find(({ kind }) => kind === 'deck')).toMatchObject({
      source: server.id,
      count: 2,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('refuses paths and symlinks outside the incoming folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'setup-links-'))
  try {
    await symlink('/etc/passwd', join(dir, 'outside.zip'))
    const sources = await incomingSources(dir)
    expect(() => chooseSources(sources, ['/etc/passwd'])).toThrow(/no longer available/)
    expect(await inspectSetupSource(sources[0])).toHaveProperty(
      'error',
      "This ZIP couldn't be read.",
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('shows the count and a whole-number percentage, rounded down, and names the finished state', () => {
  expect(teachingMaterialsProgress(0, 844)).toBe(
    '0 of 844 lesson plans and presentations done (0%).',
  )
  expect(teachingMaterialsProgress(13, 844)).toBe(
    '13 of 844 lesson plans and presentations done (1%).',
  )
  expect(teachingMaterialsProgress(843, 844)).toBe(
    '843 of 844 lesson plans and presentations done (99%).',
  )
  expect(teachingMaterialsProgress(844, 844)).toBe('Teaching materials ready')
})

describe('documents with ARES IDs (issue 1215)', () => {
  const [older, newer] = ['ARES-D-TEST0001', 'ARES-D-TEST0002']
  const copy = (
    source: string,
    date: string,
    details: Partial<Material['match']> = {},
  ): Material => ({
    match: { kind: 'document', plan, lesson: 1, name: 'quick-check', ...details },
    source,
    date,
    ...(source === INSTALLED ? {} : { row: source }),
  })

  it.each([
    [
      'an ID beats a newer copy without one',
      copy('a', '2026-11-01', { documentId: older }),
      copy('b', '2026-12-01'),
    ],
    [
      'the newest of one ID wins',
      copy('a', '2026-12-01', { documentId: older }),
      copy('b', '2026-11-01', { documentId: older }),
    ],
    [
      'a document beats the one it replaces',
      copy('a', '2026-11-01', { documentId: newer, replacesDocumentId: older }),
      copy('b', '2026-12-01', { documentId: older }),
    ],
    [
      'the installed copy stays on equal dates',
      copy(INSTALLED, '2026-12-01', { documentId: older }),
      copy('b', '2026-12-01', { documentId: older }),
    ],
  ])('%s', (_name, winner, loser) => {
    for (const items of [
      [winner, loser],
      [loser, winner],
    ])
      expect([...newestMaterials(items).values()]).toEqual([winner])
  })

  it('leaves out another format of a document that is replaced', () => {
    const successor = copy('a', '2026-12-01', {
      name: 'word',
      documentId: newer,
      replacesDocumentId: older,
    })
    const retired = copy('b', '2026-11-01', { name: 'pdf', documentId: older })
    const other = copy('b', '2026-11-01', { name: 'pdf', lesson: 2 })
    expect([...withoutRetired(newestMaterials([successor, retired, other])).values()]).toEqual([
      successor,
      other,
    ])
  })

  it('leaves out every stored copy that a chosen document moves, and no other', () => {
    const word = {
      ...copy(INSTALLED, '2026-11-01', { name: 'word', documentId: older }),
      stored: 1,
    }
    const pdf = { ...copy(INSTALLED, '2026-11-01', { name: 'pdf', documentId: older }), stored: 2 }
    const other = { ...copy(INSTALLED, '2026-11-01', { name: 'pdf', lesson: 2 }), stored: 3 }
    const successor = copy('a', '2026-12-01', {
      name: 'word',
      documentId: newer,
      replacesDocumentId: older,
      moves: [1, 2],
    })
    const left = (items: Material[]) => [...withoutRetired(newestMaterials(items)).values()]
    expect(left([word, pdf, other, successor])).toEqual([successor, other])
    // A successor that is itself replaced does not come in, so it moves nothing.
    const latest = copy('b', '2026-12-02', {
      name: 'other',
      documentId: 'ARES-D-TEST0009',
      replacesDocumentId: newer,
    })
    expect(left([pdf, successor, latest])).toEqual([pdf, latest])
  })

  it('reviews renamed copies in two ZIPs as one document, and holds one ID used for two', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'setup-documents-'))
    const seed = setupReleaseFixture()
    seed.plan.META.subject = 'Chemistry'
    const { unitId } = seed.plan.META
    const quickCheck = async (
      documentId: string,
      lesson: 1 | 9,
      text: string,
      kind = 'QuickCheck',
    ) => ({
      path: `renamed-${text}.pdf`,
      data: await pdfDocument(
        aresProperties({ documentId, kind, unitId, lessonId: seed[lesson].ids.lessonId }),
        text,
      ),
      kind: 'supporting-file',
    })
    const handout = {
      path: 'handout.pdf',
      data: await pdfDocument(
        aresProperties({ documentId: 'ARES-D-TEST0004', kind: 'CFUSheet', unitId }),
      ),
      kind: 'supporting-file',
    }
    const zips = {
      'server.zip': [
        { path: 'plan.json', data: seed.plan, kind: 'lesson-plan' },
        await quickCheck(older, 1, 'old'),
        await quickCheck(newer, 1, 'clash', 'QuickCheckAnswerKey'),
      ],
      'phone.zip': [
        await quickCheck(older, 1, 'new'),
        await quickCheck(newer, 9, 'clash', 'QuickCheckAnswerKey'),
        handout,
      ],
    }
    try {
      await writeFile(
        join(dir, 'server.zip'),
        await setupZipFixture(zips['server.zip'], '2026-11-27'),
      )
      await writeFile(
        join(dir, 'phone.zip'),
        await setupZipFixture(zips['phone.zip'], '2026-12-01'),
      )
      const req = {
        user: { id: 1, collection: 'users', roles: ['siteAdmin'] },
        payload: {
          find: vi.fn(async () => ({ docs: [] })),
          db: { drizzle: { execute: async () => ({ rows: [] }) } },
          secret: 'setup-spec',
        },
      } as unknown as PayloadRequest
      const { report, summary, selectedRows } = await reviewTeachingMaterials(
        req,
        await incomingSources(dir),
      )
      const rows = report.rows.map(({ id, file, status, detail }) => ({
        file,
        status,
        detail,
        selected: selectedRows.has(id),
      }))
      const clash = {
        status: 'check',
        detail: expect.stringContaining('have the same document ID'),
        selected: false,
      }
      expect(rows.filter(({ file }) => /pdf$/.test(file))).toEqual([
        // An older copy of the same document is not chosen, and is not an error.
        { file: 'server.zip/renamed-old.pdf', status: 'new', selected: false },
        { file: 'server.zip/renamed-clash.pdf', ...clash },
        { file: 'phone.zip/renamed-new.pdf', status: 'new', selected: true },
        { file: 'phone.zip/renamed-clash.pdf', ...clash },
        { file: 'phone.zip/handout.pdf', status: 'info', selected: false },
      ])
      expect(summary.placed).toEqual({ byId: 2, byName: 0 })
      // A kind that is not kept is not counted as a document to add.
      expect(
        summary.sources.map(({ label, counts, issues }) => [label, counts.document, issues.length]),
      ).toEqual([
        ['Already on this server', 0, 0],
        ['phone.zip', 2, 1],
        ['server.zip', 2, 1],
      ])
      expect(summary.sources.map(({ notKept }) => notKept)).toEqual([
        [],
        [
          expect.stringMatching(
            /^Check for understanding sheet\. .* 1 file: phone\.zip\/handout\.pdf\.$/,
          ),
        ],
        [],
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  /** Reviews these ZIPs with these records on the server, as a Site administrator. */
  async function review(
    zips: Record<string, { date: string; files: Parameters<typeof setupZipFixture>[0] }>,
    records: Record<string, Record<string, unknown>[]> = {},
  ) {
    const dir = await mkdtemp(join(tmpdir(), 'setup-replaced-'))
    try {
      for (const [name, { date, files }] of Object.entries(zips))
        await writeFile(join(dir, name), await setupZipFixture(files, date))
      const req = {
        user: { id: 1, collection: 'users', roles: ['siteAdmin'] },
        payload: {
          find: async ({ collection }: { collection: string }) => ({
            docs: records[collection] ?? [],
          }),
          findByID: async ({ collection, id }: { collection: string; id: number }) =>
            records[collection]?.find((doc) => doc.id === id),
          db: { drizzle: { execute: async () => ({ rows: [] }) } },
          collections: { 'supporting-files': { config: { upload: { staticDir: '/none' } } } },
          secret: 'setup-spec',
        },
      } as unknown as PayloadRequest
      const { report, summary, selectedRows } = await reviewTeachingMaterials(
        req,
        await incomingSources(dir),
      )
      const rows = report.rows.map(({ id, file, status, detail }) => ({
        file,
        status,
        detail,
        selected: selectedRows.has(id),
      }))
      return { rows, summary }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  const document = async (
    path: string,
    properties: Parameters<typeof aresProperties>[0],
    text = path,
  ) => ({
    path,
    data: await pdfDocument(aresProperties(properties), text),
    kind: 'supporting-file',
  })

  it('keeps a document that a file of another kind or unit in a second ZIP says it replaces', async () => {
    const seed = setupReleaseFixture()
    const { unitId } = seed.plan.META
    const { rows } = await review({
      'one.zip': {
        date: '2026-11-27',
        files: [
          { path: 'plan.json', data: seed.plan, kind: 'lesson-plan' },
          await document('quick-check.pdf', {
            documentId: older,
            unitId,
            lessonId: seed[1].ids.lessonId,
          }),
        ],
      },
      'two.zip': {
        date: '2026-12-01',
        files: [
          await document('materials.pdf', {
            documentId: newer,
            kind: 'StudentMaterials',
            unitId,
            replacesDocumentId: older,
          }),
        ],
      },
    })
    expect(rows.filter(({ file }) => /pdf$/.test(file))).toEqual([
      { file: 'one.zip/quick-check.pdf', status: 'new', selected: true },
      {
        file: 'two.zip/materials.pdf',
        status: 'check',
        detail: expect.stringContaining('another kind or sub-strand'),
        selected: false,
      },
    ])
  })

  it('holds a document whose ID a lesson plan in another ZIP has', async () => {
    const seed = setupReleaseFixture()
    const { unitId } = seed.plan.META
    const claim = { ...seed[1].spec, documents: { Presentation: older } }
    const { rows } = await review({
      'one.zip': {
        date: '2026-11-27',
        files: [
          { path: 'plan.json', data: seed.plan, kind: 'lesson-plan' },
          { path: 'L01.spec.json', data: claim, kind: 'lesson-deck' },
        ],
      },
      'two.zip': {
        date: '2026-12-01',
        files: [
          await document('clash.pdf', { documentId: older, kind: 'StudentMaterials', unitId }),
          await document('good.pdf', { documentId: newer, kind: 'AssessmentMaterials', unitId }),
        ],
      },
    })
    expect(rows.filter(({ file }) => /pdf$/.test(file))).toMatchObject([
      { status: 'check', detail: expect.stringContaining('already uses'), selected: false },
      { status: 'new', selected: true },
    ])
  })

  it('lists every stored copy it will move, before it asks for the password', async () => {
    const seed = setupReleaseFixture()
    const { META, LESSONS } = seed.plan
    const { unitId, filePrefix } = META
    const stored = (id: number, title: string, kind = 'student-materials') => ({
      id,
      title,
      kind,
      mimeType: 'application/pdf',
      lessonPlan: 1,
      lessonNumber: null,
      contentHash: 'sha256:old',
      filename: `${id}.pdf`,
      filesize: 1,
    })
    const records = {
      'lesson-plans': [
        { id: 1, title: 'Plants', officialVersion: 5, subjectGrade: 3, aresUnitId: unitId },
      ],
      'lesson-bundle-versions': [{ id: 5, lessonPlan: 1, meta: META, lessons: LESSONS }],
      'supporting-files': [
        stored(11, `${filePrefix}_StudentMaterials.pdf`),
        stored(12, `${filePrefix}_old_StudentMaterials.pdf`),
        stored(13, 'My own handout.pdf'),
        stored(14, `${filePrefix}_old_AssessmentMaterials.pdf`, 'assessment-materials'),
      ],
    }
    const { rows, summary } = await review(
      {
        'new.zip': {
          date: '2026-12-01',
          files: [
            await document('materials.pdf', {
              documentId: newer,
              kind: 'StudentMaterials',
              unitId,
            }),
            // A file without an ID replaces the older ARES copies too, as before.
            {
              path: `${filePrefix}_AssessmentMaterials.pdf`,
              data: await pdfDocument({}, 'assessment'),
              kind: 'supporting-file',
            },
          ],
        },
      },
      records,
    )
    expect(rows).toMatchObject([
      { status: 'replace', selected: true },
      { status: 'new', selected: true },
      { status: 'info' },
    ])
    expect(summary.requiresPassword).toBe(true)
    expect(summary.replaced).toEqual([
      {
        sentence: expect.stringMatching(/^Student Materials for /),
        titles: [`${filePrefix}_StudentMaterials.pdf`, `${filePrefix}_old_StudentMaterials.pdf`],
      },
      {
        sentence: expect.stringMatching(/^Assessment Materials for /),
        titles: [`${filePrefix}_old_AssessmentMaterials.pdf`],
      },
    ])
  })

  // Each call makes new IDs, so these tests share one release.
  const release = setupReleaseFixture()
  const { unitId } = release.plan.META
  const onServer = (documents: Record<string, unknown>[]) => {
    const { META, LESSONS } = release.plan
    return {
      'lesson-plans': [
        { id: 1, title: 'Plants', officialVersion: 5, subjectGrade: 3, aresUnitId: META.unitId },
      ],
      'lesson-bundle-versions': [{ id: 5, lessonPlan: 1, meta: META, lessons: LESSONS }],
      'supporting-files': documents.map((fields, index) => ({
        id: 11 + index,
        title: `stored-${11 + index}`,
        kind: 'student-materials',
        mimeType: 'application/pdf',
        lessonPlan: 1,
        lessonNumber: null,
        contentHash: 'sha256:old',
        filename: `${11 + index}.pdf`,
        filesize: 1,
        ...fields,
      })),
    }
  }
  const documentGroups = ({ groups }: Awaited<ReturnType<typeof review>>['summary']) =>
    groups.flatMap(({ source, kind, count }) => (kind === 'document' ? [[source, count]] : []))

  it('does not count a format that moves when its document is replaced in the other format', async () => {
    const { summary } = await review(
      {
        'new.zip': {
          date: '2026-12-01',
          files: [
            await document('new.pdf', {
              documentId: newer,
              kind: 'StudentMaterials',
              unitId,
              replacesDocumentId: older,
            }),
          ],
        },
      },
      onServer([
        { documentId: older },
        {
          documentId: older,
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
        { documentId: 'ARES-D-TEST0003', kind: 'assessment-materials' },
      ]),
    )
    expect(summary.replaced).toEqual([
      { sentence: expect.any(String), titles: ['stored-11', 'stored-12'] },
    ])
    expect(documentGroups(summary)).toEqual([
      [expect.not.stringMatching(INSTALLED), 1],
      [INSTALLED, 1],
    ])
  })

  it('says why it keeps the copy here and leaves out kinds it does not store', async () => {
    const figures = (name: string, serial: number) =>
      document(name, {
        documentId: `ARES-D-TEST001${serial}`,
        kind: 'ReferenceFigures',
        unitId,
        lessonId: release[1].ids.lessonId,
      })
    const { summary, rows } = await review(
      {
        'old.zip': {
          date: '2026-11-01',
          files: [
            await document('older.pdf', { documentId: older, kind: 'StudentMaterials', unitId }),
            ...(await Promise.all(
              ['a.pdf', 'b.pdf', 'c.pdf', 'd.pdf', 'e.pdf'].map((name, i) => figures(name, i)),
            )),
          ],
        },
      },
      onServer([{ documentId: older, aresReleaseDate: '2026-12-01' }]),
    )
    expect(rows.every(({ selected }) => !selected)).toBe(true)
    const source = summary.sources.find(({ label }) => label === 'old.zip')!
    expect(source.issues).toEqual([
      expect.stringMatching(/older\.pdf · This file is from an older ARES release .* stays\.$/),
    ])
    expect(source.notKept).toEqual([
      `Reference figures. ${PRODUCT_NAME} makes this document itself, so this copy is not kept. 5 files: old.zip/a.pdf, old.zip/b.pdf, old.zip/c.pdf and 2 more.`,
    ])
    expect(documentGroups(summary)).toEqual([[INSTALLED, 1]])
  })
})
