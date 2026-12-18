import { createHash } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { PayloadRequest } from 'payload'
import { PDFDocument } from 'pdf-lib'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { makeFullGrade } from '../../scripts/make-full-grade'
import { deckArtIds } from '../../src/decks/spec'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { fileStem, readAresUpload } from '../../src/ingest/aresUpload/inputs'

let temp: string
let totals: Awaited<ReturnType<typeof makeFullGrade>>

const options = { units: 2, lessons: 3, pictureMb: 0.55, seed: 'grade-test', withZip: true }
type Plan = { META: { unitId: string }; LESSONS: { lessonId: string }[] }

async function filePaths(out: string) {
  return (await readdir(out, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(out.length + 1))
    .sort()
}

async function diskFile(path: string) {
  return new File([await openAsBlob(path)], basename(path))
}

beforeAll(async () => {
  temp = await mkdtemp(join(tmpdir(), 'make-full-grade-'))
  totals = await makeFullGrade({ ...options, out: join(temp, 'first') })
})

afterAll(async () => {
  await rm(temp, { recursive: true, force: true })
})

it.each(['folder', 'ZIP'])(
  'passes the ARES upload check as a %s with all deck pictures',
  async (format) => {
    const folder = join(temp, 'first')
    const paths = await filePaths(folder)
    const upload =
      format === 'folder'
        ? await readAresUpload(
            await Promise.all(paths.map((path) => diskFile(join(folder, path)))),
            paths.map((path) => `first/${path}`),
          )
        : await readAresUpload([await diskFile(`${folder}.zip`)])

    // Use the real read-only preflight against a new installation with Biology Grade 10 set up.
    const req = {
      user: { collection: 'users', roles: ['siteAdmin'] },
      payload: {
        find: async ({ collection }: { collection: string }) => ({
          docs: ['subjects', 'subject-grades'].includes(collection) ? [{ id: 1 }] : [],
        }),
      },
    } as unknown as PayloadRequest
    const { report } = await checkAresUpload(req, upload.inputs, upload.digest, {
      destinations: {},
      replaceAll: false,
      replace: [],
    })
    expect(report.missing).toEqual([])
    expect(report.rows.filter((row) => row.status !== 'new' || row.warnings?.length)).toEqual([])
    const plans = report.rows.filter((row) => row.kind === 'lesson-plan')
    // The newest format is not named in the report; only an older one is.
    expect(plans.map(({ format }) => format)).toEqual([undefined, undefined])
    const bundles = plans.map(
      ({ id }) => upload.inputs.find((input) => input.id === id)!.json as Plan,
    )
    expect(bundles.map(({ LESSONS }) => LESSONS.length)).toEqual([2, 1])
    expect(new Set(bundles.map(({ META }) => META.unitId)).size).toBe(2)
    expect(
      new Set(bundles.flatMap(({ LESSONS }) => LESSONS.map(({ lessonId }) => lessonId))).size,
    ).toBe(3)

    const specs = report.rows.filter((row) => row.kind === 'lesson-deck')
    expect(specs).toHaveLength(3)
    const aids = report.rows.filter((row) => row.kind === 'teacher-aids')
    expect(aids.map(({ requires }) => requires?.[0]).sort()).toEqual(
      specs.map(({ id }) => id).sort(),
    )
    const pictures = new Map(
      upload.inputs.filter(({ picture }) => picture).map((input) => [input.id, input]),
    )
    for (const spec of specs) {
      const raw = upload.inputs.find(({ id }) => id === spec.id)!.json!
      const matches = report.rows
        .filter((row) => row.kind === 'deck-art' && row.requires?.includes(spec.id))
        .map(({ id }) => pictures.get(id)!)
      expect(new Set(matches.map(({ path }) => fileStem(path)))).toEqual(deckArtIds(raw))
      const bytes = matches.reduce((sum, input) => sum + input.bytes.length, 0)
      expect(bytes).toBeGreaterThanOrEqual(550_000)
      expect(bytes).toBeLessThan(551_000)
    }
    const hashes = [...pictures.values()].map(({ bytes }) =>
      createHash('sha256').update(bytes).digest('hex'),
    )
    expect(new Set(hashes).size).toBe(pictures.size)
    const bytes = upload.inputs.reduce((sum, input) => sum + input.bytes.length, 0)
    expect(totals).toMatchObject({
      lessons: 3,
      files: paths.length,
      pictures: pictures.size,
      bytes,
    })
  },
)

it('writes byte-identical files and ZIPs for the same seed', async () => {
  const first = join(temp, 'first')
  const second = join(temp, 'second')
  await makeFullGrade({ ...options, out: second })
  const paths = await filePaths(first)
  expect(await filePaths(second)).toEqual(paths)
  for (const path of paths) {
    expect(
      (await readFile(join(second, path))).equals(await readFile(join(first, path))),
      path,
    ).toBe(true)
  }
  expect((await readFile(`${second}.zip`)).equals(await readFile(`${first}.zip`))).toBe(true)
})

it('uses the seed for both unit and lesson IDs', async () => {
  const first = join(temp, 'first')
  const other = join(temp, 'other-seed')
  await makeFullGrade({ ...options, out: other, seed: 'other-seed', withZip: false })
  for (const path of (await filePaths(first)).filter((path) => path.endsWith('_data.json'))) {
    const original: Plan = JSON.parse(await readFile(join(first, path), 'utf8'))
    const changed: Plan = JSON.parse(await readFile(join(other, path), 'utf8'))
    expect(changed.META.unitId).not.toBe(original.META.unitId)
    for (const [index, { lessonId }] of changed.LESSONS.entries()) {
      expect(lessonId).not.toBe(original.LESSONS[index].lessonId)
    }
  }
})

it('puts --grade in the plans and adds a placed Quick Check and answer key for every lesson', async () => {
  const out = join(temp, 'grade-11')
  const totals = await makeFullGrade({
    ...options,
    out,
    pictureMb: 0.05,
    withZip: false,
    grade: 11,
    quickChecks: true,
  })
  const paths = await filePaths(out)
  const upload = await readAresUpload(
    await Promise.all(paths.map((path) => diskFile(join(out, path)))),
    paths.map((path) => `grade-11/${path}`),
  )
  const req = {
    user: { collection: 'users', roles: ['siteAdmin'] },
    payload: {
      secret: 'unit-test',
      find: async ({ collection }: { collection: string }) => ({
        docs: ['subjects', 'subject-grades'].includes(collection) ? [{ id: 1 }] : [],
      }),
    },
  } as unknown as PayloadRequest
  const { report } = await checkAresUpload(req, upload.inputs, upload.digest, {
    destinations: {},
    replaceAll: false,
    replace: [],
  })
  expect(report.missing).toEqual([])
  const plans = report.rows.filter((row) => row.kind === 'lesson-plan')
  const bundles = plans.map(
    ({ id }) =>
      upload.inputs.find((input) => input.id === id)!.json as {
        META: { grade: number; substrand_name: string }
        LESSONS: { title: string }[]
      },
  )
  expect(bundles.map(({ META }) => META.grade)).toEqual([11, 11])
  expect(bundles.map(({ META }) => META.substrand_name)).toEqual([
    'Synthetic Cell Structure G11 1',
    'Synthetic Cell Structure G11 2',
  ])
  expect(
    bundles.flatMap(({ LESSONS }) =>
      LESSONS.map(({ title }) => / \(G11 U\d L\d\)$/.exec(title)?.[0]),
    ),
  ).toEqual([' (G11 U1 L1)', ' (G11 U1 L2)', ' (G11 U2 L1)'])

  // Two quiz lists (one per unit) place the six PDFs; everything else is new and without warnings.
  const lists = report.rows.filter((row) => row.kind === 'quick-check-list')
  expect(lists.map(({ status }) => status)).toEqual(['info', 'info'])
  expect(
    report.rows.filter(
      (row) => row.kind !== 'quick-check-list' && (row.status !== 'new' || row.warnings?.length),
    ),
  ).toEqual([])
  const documents = report.rows.filter((row) => row.kind === 'supporting-file')
  expect(documents.map(({ sentence }) => sentence.split(' for ')[0]).sort()).toEqual([
    'Answer Key',
    'Answer Key',
    'Answer Key',
    'Quick Check',
    'Quick Check',
    'Quick Check',
  ])
  for (const lesson of ['U1 L1', 'U1 L2', 'U2 L1'])
    expect(documents.filter(({ sentence }) => sentence.includes(`(G11 ${lesson})`))).toHaveLength(2)
  expect(totals).toMatchObject({ lessons: 3, documents: 6, files: paths.length })

  // Each PDF is one a reader opens, not only one that starts with %PDF-: its last `startxref`
  // points at a cross-reference table, its trailer names the catalog, and it has one page.
  const pdfs = paths.filter((path) => path.endsWith('.pdf'))
  expect(pdfs).toHaveLength(6)
  for (const path of pdfs) {
    const bytes = await readFile(join(out, path))
    const text = bytes.toString('latin1')
    const offset = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(text)?.[1])
    expect(text.slice(offset, offset + 4), path).toBe('xref')
    expect(text.slice(offset), path).toMatch(/trailer\s*<<[^>]*\/Root \d+ 0 R/)
    const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false })
    expect(pdf.getPageCount(), path).toBe(1)
  }
})
