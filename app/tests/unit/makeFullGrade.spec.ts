import { createHash } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { PayloadRequest } from 'payload'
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
      user: { roles: ['siteAdmin'] },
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
