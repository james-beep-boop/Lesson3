/**
 * Issue 1215: Quick Checks, answer keys and materials placed and replaced by the ARES document ID
 * inside them, with the real database: one transaction, Recently deleted, restores, the unique index,
 * Set up this school and the server folder. `tests/unit/documentsById.spec.ts` covers each rule.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import fixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { documentIdErrors, documentIdHolders } from '../../src/decks/versionIdentity'
import { recentlyDeletedEndpoints } from '../../src/endpoints/recentlyDeleted'
import { ingestItems } from '../../src/ingest'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { commitAresUpload } from '../../src/ingest/aresUpload/commit'
import { readAresUpload } from '../../src/ingest/aresUpload/inputs'
import { selectedRows } from '../../src/ingest/aresUpload/selection'
import type { UploadChoices } from '../../src/ingest/aresUpload/types'
import { importLessons } from '../../src/ingest/importLessons'
import { INSTALLED } from '../../src/ingest/schoolSetup/plan'
import { reviewTeachingMaterials } from '../../src/ingest/schoolSetup/review'
import { runSetupImport } from '../../src/ingest/schoolSetup/run'
import { incomingSources } from '../../src/ingest/schoolSetup/sources'
import { listDeletedItems, supportingFilePath } from '../../src/lib/deletedItems'
import type { SupportingFile } from '../../src/payload-types'
import { aresProperties, officeDocument, pdfDocument } from '../helpers/aresDocument'
import { drizzleOf } from '../helpers/db'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { setupZipFixture } from '../helpers/setupZip'

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const PDF = 'application/pdf'
const unitId = 'ARES-U-B1215001'
const otherUnitId = 'ARES-U-B1215002'
const lessonId = (number: number, unit = 0) => `ARES-L-B12150${unit}${number}`
const prefix = `${MARK}Documents`

let fx: RoleFixture
let planId: number
let otherPlanId: number
let identified: ReturnType<typeof planData>
let serial = 0
/** A new document ID for each document, so tests do not meet each other's files. */
const newId = () => `ARES-D-B1215${String(++serial).padStart(3, '0')}`

function planData(unit: string, unitNumber: number, substrand: string) {
  return {
    ...fixture,
    schemaVersion: '1.2.0',
    META: {
      ...fixture.META,
      unitId: unit,
      subject: fx.subject.name,
      grade: fx.subjectGrade.grade,
      filePrefix: `${prefix}${unitNumber || ''}`,
      titleDoc: `${MARK}Documents by ID ${unitNumber}`,
      substrand_id: substrand,
      substrand_name: `Documents by ID ${unitNumber}`,
    },
    UNIT: null,
    FINAL_EXPLANATION: null,
    SUMMARY_TABLE: null,
    LESSONS: fixture.LESSONS.slice(0, 4).map((row, index) => ({
      ...row,
      lessonId: lessonId(index + 1, unitNumber),
    })),
  }
}

const siteReq = () =>
  createLocalReq({ user: { ...fx.users.siteAdmin, collection: 'users' } }, fx.payload)

type Properties = Partial<Record<string, string>> & { documentId: string }
const properties = (own: Properties) => {
  const { lessonId: _lesson, ...rest } = aresProperties({ unitId, ...own })
  return _lesson ? { ...rest, lessonId: own.lessonId ?? lessonId(3) } : rest
}
const word = (own: Properties, text?: string) => officeDocument(properties(own), text)
const pdf = (own: Properties, text?: string) => pdfDocument(properties(own), text)

async function upload(
  files: Record<string, Buffer>,
  { date, ...options }: Partial<UploadChoices> & { date?: string } = {},
) {
  const choices = { destinations: {}, replace: [], replaceAll: true, ...options }
  const req = await siteReq()
  const { inputs, digest } = await readAresUpload(
    Object.entries(files).map(([name, bytes]) => new File([new Uint8Array(bytes)], name)),
  )
  if (date) for (const input of inputs) input.release = { id: `r-${date}`, date }
  const check = () => checkAresUpload(req, inputs, digest, choices)
  const checked = await check()
  const { rows } = checked.report
  return { rows, commit: () => commitAresUpload(checked, selectedRows(rows, choices), check) }
}

async function imported(...args: Parameters<typeof upload>) {
  const { rows, commit } = await upload(...args)
  await commit()
  return rows
}

const filesOf = async (id = planId) =>
  (
    await fx.payload.find({
      collection: 'supporting-files',
      where: { lessonPlan: { equals: id } },
      sort: 'id',
      depth: 0,
      pagination: false,
    })
  ).docs

const titles = async (id?: number) => (await filesOf(id)).map(({ title }) => title)

const held = async (title: string) =>
  (await listDeletedItems(await siteReq())).filter((item) => item.title === title)

async function restore(title: string) {
  const [item] = await held(title)
  expect(item, title).toBeDefined()
  const req = await siteReq()
  req.routeParams = { id: item.id }
  return recentlyDeletedEndpoints[1].handler(req)
}

/** A file that came in before ARES wrote IDs, or that a person added. */
const withoutId = async (
  title: string,
  bytes: Buffer,
  data: Partial<SupportingFile> = {},
  mimetype = PDF,
) =>
  fx.payload.create({
    collection: 'supporting-files',
    user: fx.users.siteAdmin,
    data: { lessonPlan: planId, title, kind: 'student-materials', ...data },
    file: { name: title, mimetype, data: bytes, size: bytes.length },
  })

beforeAll(async () => {
  fx = await setupRoleFixture()
  identified = planData(unitId, 0, '99.1215')
  const other = planData(otherUnitId, 1, '99.1216')
  const [plan] = await ingestItems(fx.payload, [{ name: 'plan.json', extract: () => identified }])
  planId = plan.id
  const [second] = await ingestItems(fx.payload, [{ name: 'other.json', extract: () => other }])
  otherPlanId = second.id
}, 60_000)

beforeEach(async () => {
  for (const id of [planId, otherPlanId])
    await fx.payload.delete({
      collection: 'supporting-files',
      where: { lessonPlan: { equals: id } },
      req: await siteReq(),
    })
})

afterAll(async () => {
  vi.restoreAllMocks()
  await fx?.teardown()
})

it.each([
  ['QuickCheck', 'quick-check', 3],
  ['QuickCheckAnswerKey', 'answer-key', 3],
  ['StudentMaterials', 'student-materials', null],
  ['MaterialsTeacherKey', 'materials-teacher-key', null],
  ['AssessmentMaterials', 'assessment-materials', null],
])('stores a renamed %s as Word and PDF under one ID', async (kind, stored, lessonNumber) => {
  const documentId = newId()
  const rows = await imported({
    'renamed.docx': await word({ documentId, kind }),
    // The name points to another plan and lesson, and is not used.
    [`${prefix}1_L1_AnswerKey.pdf`]: await pdf({ documentId, kind }),
  })
  expect(rows).toMatchObject([
    { status: 'new', placedBy: 'id' },
    { status: 'new', placedBy: 'id' },
  ])
  const place = {
    documentId,
    kind: stored,
    lessonNumber,
    lessonKey: lessonNumber ? `ares:${lessonId(3)}` : null,
  }
  expect(await filesOf()).toMatchObject([
    { ...place, title: 'renamed.docx', mimeType: DOCX },
    { ...place, title: `${prefix}1_L1_AnswerKey.pdf`, mimeType: PDF },
  ])
  expect(await filesOf(otherPlanId)).toEqual([])
})

it('replaces a changed file, keeps its other format, and restores only a free ID and place', async () => {
  const documentId = newId()
  const first = await word({ documentId }, 'first')
  await imported({ 'first.docx': first })
  expect(await imported({ 'renamed.docx': first })).toMatchObject([{ status: 'unchanged' }])
  await imported({ 'second-format.pdf': await pdf({ documentId }) })
  const [old, pdfCopy] = await filesOf()

  const [row] = await imported({ 'second.docx': await word({ documentId }, 'second') })
  expect(row).toMatchObject({
    status: 'replace',
    detail: 'Replaces “first.docx”, which moves to Recently deleted.',
  })
  expect(await filesOf()).toMatchObject([
    { id: pdfCopy.id },
    { title: 'second.docx', documentId, mimeType: DOCX },
  ])
  // Moved, not deleted: its bytes are still here.
  expect(await held('first.docx')).toHaveLength(1)
  expect(await readFile(supportingFilePath(fx.payload, old.filename))).toEqual(first)

  await expect(restore('first.docx')).rejects.toMatchObject({
    status: 409,
    message: 'A newer copy of this document is already here, so this one cannot be restored.',
  })
  const [, current] = await filesOf()
  await fx.payload.delete({
    collection: 'supporting-files',
    id: current.id,
    req: await siteReq(),
  })
  // The PDF of the same document does not stop it.
  expect((await restore('first.docx')).status).toBe(200)
  expect(await filesOf()).toMatchObject([
    { id: old.id, title: 'first.docx', documentId, lessonKey: `ares:${lessonId(3)}` },
    { id: pdfCopy.id },
  ])
})

it('keeps a newer release unless it is chosen', async () => {
  const documentId = newId()
  await imported({ 'newer.pdf': await pdf({ documentId }, 'newer') }, { date: '2026-12-01' })
  const older = { 'older.pdf': await pdf({ documentId }, 'older') }
  const [row] = await imported(older, { date: '2026-11-01' })
  expect(row).toMatchObject({ status: 'replace', individual: true, olderRelease: true })
  expect(await titles()).toEqual(['newer.pdf'])
  await imported(older, { date: '2026-11-01', replace: [row.id] })
  expect(await titles()).toEqual(['older.pdf'])
})

it('leaves the old file in place when the import fails', async () => {
  const documentId = newId()
  const first = await pdf({ documentId }, 'kept')
  await imported({ 'kept.pdf': first })
  const [old] = await filesOf()
  const { commit } = await upload({ 'failed.pdf': await pdf({ documentId }, 'failed') })
  const create = vi.spyOn(fx.payload, 'create').mockRejectedValueOnce(new Error('disk full'))
  try {
    await expect(commit()).rejects.toThrow()
    expect(create).toHaveBeenCalledOnce()
  } finally {
    create.mockRestore()
  }
  expect(await filesOf()).toEqual([old])
  expect(await readFile(supportingFilePath(fx.payload, old.filename))).toEqual(first)
  expect(await held('kept.pdf')).toEqual([])
})

it('replaces every format of a retired document, in its own plan only', async () => {
  const [retired, documentId] = [newId(), newId()]
  await imported({
    'retired.docx': await word({ documentId: retired }),
    'retired.pdf': await pdf({ documentId: retired }),
  })
  const elsewhere = await upload({
    'elsewhere.pdf': await pdf({
      documentId,
      replacesDocumentId: retired,
      unitId: otherUnitId,
      lessonId: lessonId(3, 1),
    }),
  })
  expect(elsewhere.rows).toMatchObject([
    { status: 'check', detail: expect.stringContaining('another kind or sub-strand') },
  ])
  // Both formats of the successor name the same older copies.
  await imported({
    'successor.docx': await word({ documentId, replacesDocumentId: retired }),
    'successor.pdf': await pdf({ documentId, replacesDocumentId: retired }),
  })
  expect(await titles()).toEqual(['successor.docx', 'successor.pdf'])
  expect(await held('retired.docx')).toHaveLength(1)
  expect(await held('retired.pdf')).toHaveLength(1)
  await expect(restore('retired.pdf')).rejects.toMatchObject({ status: 409 })
})

it('replaces the ARES copies without IDs, never a person’s own file, and then refuses names', async () => {
  const name = `${prefix}_StudentMaterials`
  const [bytes, otherBytes] = [await pdfDocument({}, 'old'), await pdfDocument({}, 'older')]
  await withoutId(`${name}.pdf`, bytes)
  await withoutId(`${prefix}_old_StudentMaterials.pdf`, otherBytes)
  await withoutId('My own handout.pdf', bytes)
  await withoutId(`${name}.docx`, await officeDocument(), {}, DOCX)

  const documentId = newId()
  const [row] = await imported({
    'materials.pdf': await pdf({ documentId, kind: 'StudentMaterials' }),
  })
  expect(row.detail).toBe(
    `Replaces “${name}.pdf” and “${prefix}_old_StudentMaterials.pdf”, which move to Recently deleted.`,
  )
  const now = ['My own handout.pdf', `${name}.docx`, 'materials.pdf']
  expect(await titles()).toEqual(now)

  const [refused] = await imported({ [`${name}.pdf`]: otherBytes })
  expect(refused).toMatchObject({
    status: 'refused',
    detail: expect.stringContaining('A newer copy of this document'),
  })
  expect(await titles()).toEqual(now)
  await expect(restore(`${name}.pdf`)).rejects.toMatchObject({ status: 409 })
  // A person's own file shares the place, so its restore is not refused.
  const [own] = await filesOf()
  await fx.payload.delete({ collection: 'supporting-files', id: own.id, req: await siteReq() })
  expect((await restore('My own handout.pdf')).status).toBe(200)
})

it('does not restore a document beside a newer ARES copy without an ID', async () => {
  const documentId = newId()
  const [title, newer] = ['with-an-id.pdf', `${prefix}_StudentMaterials.pdf`]
  await imported({ [title]: await pdf({ documentId, kind: 'StudentMaterials' }) })
  const [own] = await filesOf()
  await fx.payload.delete({ collection: 'supporting-files', id: own.id, req: await siteReq() })
  // The place is free, so the name still works.
  expect(await imported({ [newer]: await pdfDocument({}, 'newer') })).toMatchObject([
    { status: 'new', placedBy: 'file name' },
  ])
  await expect(restore(title)).rejects.toMatchObject({
    status: 409,
    message: 'A newer copy of this document is already here, so this one cannot be restored.',
  })
  expect(await titles()).toEqual([newer])
  await fx.payload.delete({
    collection: 'supporting-files',
    where: { lessonPlan: { equals: planId } },
    req: await siteReq(),
  })
  expect((await restore(title)).status).toBe(200)
})

it('adds the other files when a new lesson plan in the upload has the ID of a Quick Check', async () => {
  const [taken, free] = [newId(), newId()]
  const claimed = planData('ARES-U-B1215003', 2, '99.1217')
  const { rows, commit } = await upload({
    'plan.json': Buffer.from(
      JSON.stringify({
        ...claimed,
        schemaVersion: '1.3.0',
        META: { ...claimed.META, documents: { LessonSequence: taken } },
      }),
    ),
    'taken.pdf': await pdf({ documentId: taken }),
    'free.pdf': await pdf({ documentId: free, kind: 'StudentMaterials' }),
  })
  expect(rows).toMatchObject([
    { status: 'new' },
    { status: 'check', detail: expect.stringContaining('Another document already uses') },
    { status: 'new' },
  ])
  await commit()
  expect(await titles()).toEqual(['free.pdf'])
})

it('shares one document ID check with lesson plans and presentations', async () => {
  const [planDocument, deckDocument, ownDocument] = [newId(), newId(), newId()]
  const db = drizzleOf(fx.payload)
  const { officialVersion } = await fx.payload.findByID({
    collection: 'lesson-plans',
    id: planId,
    depth: 0,
  })
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      lessonPlan: planId,
      subjectGrade: fx.subjectGrade.id,
      lessonNumber: 1,
      substrandId: '99.1215',
      title: `${MARK}Presentation with an ID`,
      importFingerprint: 'document-id-files',
    },
  })
  const setPlanDocument = (id: string | null) =>
    db.execute(sql`
      UPDATE lesson_bundle_versions SET meta_documents_summary_table = ${id}
      WHERE id = ${officialVersion as number}`)
  await setPlanDocument(planDocument)
  await db.execute(sql`
    UPDATE decks SET documents_presentation = ${deckDocument} WHERE id = ${deck.id}`)
  try {
    for (const documentId of [planDocument, deckDocument]) {
      const { rows } = await upload({ 'taken.pdf': await pdf({ documentId }) })
      expect(rows).toMatchObject([
        { status: 'check', detail: expect.stringContaining('Another document already uses') },
      ])
    }

    // The other way round, for a presentation, a handout or a lesson plan document.
    await imported({ 'own.pdf': await pdf({ documentId: ownDocument }) })
    const [own] = await filesOf()
    const holders = await documentIdHolders(await siteReq(), [{ id: ownDocument }])
    expect(holders).toMatchObject([{ id: ownDocument, deck: null, file: own.id }])
    for (const file of [
      { raw: { documents: { Presentation: ownDocument } } },
      { raw: {}, aids: { aids: [{ title: 'Handout', documentId: ownDocument }] } },
    ])
      expect(documentIdErrors(file as never, holders, deck.id)).toEqual([
        expect.stringContaining(`${ownDocument} already belongs to quick-check of “own.pdf”`),
      ])

    // It is deleted, and a lesson plan document takes its ID.
    await fx.payload.delete({ collection: 'supporting-files', id: own.id, req: await siteReq() })
    await setPlanDocument(ownDocument)
    await expect(restore('own.pdf')).rejects.toMatchObject({
      status: 409,
      message: 'Another document now uses a document ID of this item.',
    })
  } finally {
    await setPlanDocument(null)
    await fx.payload.delete({ collection: 'decks', id: deck.id, req: await siteReq() })
  }
})

it('refuses to restore a lesson plan whose document ID is now used in another plan', async () => {
  const documentId = newId()
  const first = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Plan with a document`, subjectGrade: fx.subjectGrade.id },
  })
  const file = await withoutId('with-plan.pdf', await pdfDocument(), { lessonPlan: first.id })
  await drizzleOf(fx.payload).execute(sql`
    UPDATE supporting_files SET document_id = ${documentId} WHERE id = ${file.id}`)
  await fx.payload.delete({ collection: 'lesson-plans', id: first.id, req: await siteReq() })
  await imported({ 'now-here.pdf': await pdf({ documentId, kind: 'StudentMaterials' }) })
  await expect(restore(first.title)).rejects.toMatchObject({
    status: 409,
    message: 'Another document now uses a document ID of this item.',
  })
})

it('lets no request set the ID, and the database keep one file for each ID and type', async () => {
  const documentId = newId()
  const asked = await withoutId('asked.pdf', await pdfDocument(), {
    documentId,
  } as Partial<SupportingFile>)
  expect(asked.documentId ?? null).toBeNull()
  await imported({ 'official.pdf': await pdf({ documentId }) })
  const own = (await filesOf()).find(({ title }) => title === 'official.pdf')!
  const change = { collection: 'supporting-files', id: own.id, data: { documentId: null } } as const
  await expect(
    fx.payload.update({ ...change, user: fx.users.siteAdmin, overrideAccess: false }),
  ).rejects.toMatchObject({ status: 403 })
  // The app's own later writes keep it too.
  const context = { importingSupportingFiles: true }
  expect(await fx.payload.update({ ...change, context })).toMatchObject({ documentId })
  await expect(
    drizzleOf(fx.payload).execute(sql`
      UPDATE supporting_files SET document_id = ${documentId} WHERE id = ${asked.id}`),
  ).rejects.toThrow()
})

it('replaces copies from the server folder', async () => {
  const documentId = newId()
  await imported({ 'before.pdf': await pdf({ documentId }, 'before') }, { date: '2026-12-01' })
  const root = await mkdtemp(join(tmpdir(), 'document-ids-'))
  const lines: string[] = []
  const run = (yes: boolean) =>
    importLessons(fx.payload, root, {
      yes,
      ask: async () => true,
      print: (line) => lines.push(line),
    })
  const release = async (date: string, text: string) => {
    const zip = await setupZipFixture(
      [
        {
          path: 'any/name.pdf',
          data: await pdf({ documentId }, text),
          kind: 'supporting-file',
        },
      ],
      date,
    )
    // The folder holds the release's own files, so write what the ZIP lists.
    const { default: JSZip } = await import('jszip')
    const { files } = await JSZip.loadAsync(zip)
    await mkdir(join(root, 'any'), { recursive: true })
    for (const entry of Object.values(files))
      if (!entry.dir) await writeFile(join(root, entry.name), await entry.async('nodebuffer'))
  }
  try {
    // An older release is left out, and says so, without a question.
    await release('2026-11-01', 'older')
    expect(await run(true), lines.join('\n')).toBe(0)
    expect(await titles()).toEqual(['before.pdf'])
    expect(lines.join('\n')).toContain('from an older ARES release')

    await release('2026-12-20', 'after')
    expect(await run(true), lines.join('\n')).toBe(0)
    expect(await filesOf()).toMatchObject([
      { title: 'name.pdf', documentId, aresReleaseDate: '2026-12-20' },
    ])
    expect(await held('before.pdf')).toHaveLength(1)
    expect(lines.at(-1)).toContain('Placed by document or lesson ID: 1 file.')

    // An older copy without an ID is left out, and holds back nothing else.
    const materials = await pdf({ documentId: newId(), kind: 'StudentMaterials' })
    await imported({ 'materials.pdf': materials })
    await rm(join(root, 'LESSONS.json'))
    await writeFile(join(root, 'any/name.pdf'), await pdf({ documentId }, 'latest'))
    await writeFile(
      join(root, `any/${prefix}_StudentMaterials.pdf`),
      await pdfDocument({}, 'older copy'),
    )
    expect(await run(true), lines.join('\n')).toBe(2)
    expect((await titles()).sort()).toEqual(['materials.pdf', 'name.pdf'])
    expect(await held('name.pdf')).toHaveLength(1)
    expect(lines.at(-1)).toMatch(/imported 1 file\..* Not imported: .*A newer copy/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

it('treats copies with one ID as the same material in Set up this school', async () => {
  const documentId = newId()
  const old = `${prefix}_set_up_StudentMaterials.pdf`
  await withoutId(old, await pdfDocument({}, 'without an ID'))
  await withoutId('My notes.pdf', await pdfDocument({}, 'mine'))
  const dir = await mkdtemp(join(tmpdir(), `setup-${randomUUID()}`))
  vi.stubEnv('SCHOOL_INCOMING_DIR', dir)
  const zip = async (name: string, date: string) =>
    writeFile(
      join(dir, `${name}.zip`),
      await setupZipFixture(
        [
          {
            path: `${name}.pdf`,
            data: await pdf({ documentId, kind: 'StudentMaterials' }, name),
            kind: 'supporting-file',
          },
        ],
        date,
      ),
    )
  try {
    await zip('november', '2026-11-27')
    await zip('december', '2026-12-01')
    const req = await siteReq()
    const setUp = async () => {
      const sources = (await incomingSources()).map(({ id }) => id)
      const selected = [INSTALLED, ...sources]
      const review = await reviewTeachingMaterials(req, await incomingSources(), selected)
      return {
        review,
        run: () =>
          runSetupImport(req, {
            owner: fx.users.siteAdmin.id,
            sources,
            selected,
            review: review.report.checkToken,
          }),
      }
    }
    const { review, run } = await setUp()
    expect(review.selectedRows.size, JSON.stringify(review.report.rows)).toBe(1)
    expect(review.summary.requiresPassword).toBe(true)
    expect(review.summary.replaced).toEqual([
      { sentence: expect.stringMatching(/^Student Materials for /), titles: [old] },
    ])
    await run()
    expect(await filesOf()).toMatchObject([
      { title: 'My notes.pdf' },
      { title: 'december.pdf', documentId, aresReleaseDate: '2026-12-01' },
    ])
    expect(await held(old)).toHaveLength(1)
    // Nothing is left to add, and the November copy is not offered again.
    expect((await setUp()).review.selectedRows.size).toBe(0)
  } finally {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  }
}, 60_000)

it('follows a lesson that ARES renumbers', async () => {
  const documentId = newId()
  await imported({ 'before-renumber.pdf': await pdf({ documentId }, 'before') })
  const reordered = {
    ...identified,
    LESSONS: [0, 1, 3, 2].map((index, position) => ({
      ...identified.LESSONS[index],
      number: position + 1,
    })),
  }
  await ingestItems(fx.payload, [{ name: 'reordered.json', extract: () => reordered }])
  const {
    docs: [latest],
  } = await fx.payload.find({
    collection: 'lesson-bundle-versions',
    where: { lessonPlan: { equals: planId } },
    sort: '-id',
    limit: 1,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: planId,
    data: { officialVersion: latest.id },
  })
  // The name still has the old number.
  const [row] = await imported({
    [`${prefix}_L3_QuickCheck.pdf`]: await pdf({ documentId }, 'after'),
  })
  expect(row).toMatchObject({ status: 'replace', sentence: expect.stringContaining('Lesson 4') })
  expect(await filesOf()).toMatchObject([
    { documentId, lessonNumber: 4, lessonKey: `ares:${lessonId(3)}` },
  ])
})
