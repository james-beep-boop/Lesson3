import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PayloadRequest } from 'payload'
import sharp from 'sharp'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { makeFullGrade } from '../../scripts/make-full-grade'
import deck from '../../src/decks/vendor/fixtures/L9.spec.json'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { indexAresFolder } from '../../src/ingest/aresUpload/folder'
import { loadOfficialPlans } from '../../src/ingest/aresUpload/plans'
import { taxonomyKey } from '../../src/ingest/taxonomy'

vi.mock('../../src/ingest/aresUpload/plans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/ingest/aresUpload/plans')>()),
  loadOfficialPlans: vi.fn(async () => []),
}))

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'import-lessons-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it.each(['root', 'file', 'directory'])('refuses a symbolic link at the %s', async (where) => {
  const source = join(root, 'source')
  await mkdir(source)
  const file = join(source, 'plan.json')
  await writeFile(file, '{}')
  const link = join(where === 'root' ? root : source, 'link')
  await symlink(where === 'file' ? file : source, link)
  await expect(
    indexAresFolder({} as PayloadRequest, where === 'root' ? link : source),
  ).rejects.toThrow('Symbolic links are not supported')
})

it('refuses to load a file that changed after indexing', async () => {
  const file = join(root, 'future-format.json')
  await writeFile(file, '{}')
  await writeFile(
    join(root, 'LESSONS.json'),
    JSON.stringify({
      format: 1,
      release: { id: 'test', date: '2026-12-08' },
      schemaVersion: '1.2.0',
      minProgram: '1.08',
      files: { 'future-format.json': { kind: 'future-format', sha256: '0'.repeat(64) } },
    }),
  )
  const folder = await indexAresFolder({} as PayloadRequest, root)
  expect(folder.units).toHaveLength(1)
  await writeFile(file, '{"changed":true}')
  await expect(folder.readUnit(folder.units[0])).rejects.toThrow('may have changed')
})

it('keeps picture metadata in the unit and reads the bytes from disk on demand', async () => {
  const file = join(root, 'picture.jpeg')
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer()
  await writeFile(file, bytes)
  const folder = await indexAresFolder({} as PayloadRequest, root)
  expect(folder.units).toHaveLength(1)
  const { inputs } = await folder.readUnit(folder.units[0])
  expect(inputs).toHaveLength(1)
  const { picture } = inputs[0]
  expect(inputs[0].bytes.length).toBe(0)
  expect(picture).toMatchObject({ name: 'picture.jpeg', size: bytes.length })
  if (!picture || 'data' in picture) throw new Error('Expected a disk-backed picture')
  expect(await picture.read()).toEqual(bytes)
  await writeFile(file, Buffer.alloc(bytes.length))
  await expect(picture.read()).rejects.toThrow('may have changed')
})

it('checks a presentation and its companions together even in a differently numbered folder', async () => {
  const ids = { unitId: 'ARES-U-ABCDEF01', lessonId: 'ARES-L-ABCDEF01' }
  const path = 'Chemistry/SS2.1_Acids_and_Bases'
  const wrongIds = { ...ids, unitId: 'ARES-U-ABCDEF02' }
  await mkdir(join(root, path), { recursive: true })
  for (const [name, value] of [
    ['L3.spec.json', { ...deck, ...ids }],
    ['L4.aids.json', { ...ids, aids: [] }],
    ['L03.ids.json', wrongIds],
  ] as const) {
    await writeFile(join(root, path, name), JSON.stringify(value))
  }
  const plans = [
    {
      id: 1,
      official: 1,
      subjectGrade: 1,
      subject: 'Chemistry',
      grade: 10,
      title: 'Acids and Bases',
      substrandId: '3.1',
      prefix: 'Chemistry_Acids_and_Bases',
      outputDir: 'Chemistry/SS3.1_Acids_and_Bases',
      unitId: ids.unitId,
      lessonIds: [ids.lessonId],
      lessons: [{ number: 1, title: 'Comparing acids and bases' }],
    },
  ]
  vi.mocked(loadOfficialPlans).mockResolvedValueOnce(plans).mockResolvedValueOnce(plans)
  const req = {} as PayloadRequest
  const folder = await indexAresFolder(req, root)
  expect(folder.units).toHaveLength(1)
  const { inputs, digest } = await folder.readUnit(folder.units[0])
  const { report } = await checkAresUpload(
    req,
    inputs,
    digest,
    {
      destinations: {},
      replace: [],
      replaceAll: false,
    },
    { folder: true },
  )
  expect(report.rows).toMatchObject([
    {
      kind: 'lesson-deck',
      status: 'check',
      detail: "This presentation and its ID file don't agree. Ask whoever made the files.",
    },
    { kind: 'presentation-ids', status: 'info' },
    {
      kind: 'teacher-aids',
      status: 'check',
      // It names its presentation, which may sit anywhere in the report.
      detail: expect.stringMatching(/^Decide on its presentation \(.*L3\.spec\.json\) first\.$/),
    },
  ])
})

it('checks each synthetic unit independently with the web upload registry', async () => {
  const directory = join(root, 'grade')
  const generated = await makeFullGrade({
    out: directory,
    units: 2,
    lessons: 3,
    pictureMb: 0.55,
    seed: 'folder-check',
  })
  const req = {
    payload: {
      find: async ({ collection }: { collection: string }) => ({
        docs: ['subjects', 'subject-grades'].includes(collection) ? [{ id: 1 }] : [],
      }),
    },
  } as unknown as PayloadRequest
  const folder = await indexAresFolder(req, directory)
  expect(folder.units).toHaveLength(2)
  let pictures = 0
  for (const unit of folder.units) {
    const { inputs, digest } = await folder.readUnit(unit)
    const { report } = await checkAresUpload(
      req,
      inputs,
      digest,
      {
        destinations: {},
        replace: [],
        replaceAll: false,
      },
      { folder: true },
    )
    expect(report.rows.filter(({ status }) => status !== 'new')).toEqual([])
    expect(report.rows.filter(({ kind }) => kind === 'lesson-plan')).toHaveLength(1)
    pictures += report.rows.filter(({ kind }) => kind === 'deck-art').length
  }
  expect(pictures).toBe(generated.pictures)
})

it('binds a unit to its reviewed taxonomy and accepts the exact grade the job created', async () => {
  const directory = join(root, 'grade')
  await makeFullGrade({ out: directory, units: 2, lessons: 2, pictureMb: 0.55, seed: 'taxonomy' })
  let taxonomyExists = false
  const req = {
    payload: {
      find: async ({ collection }: { collection: string }) => ({
        docs: !taxonomyExists
          ? []
          : collection === 'subjects'
            ? [{ id: 1, name: 'Biology' }]
            : collection === 'subject-grades'
              ? [{ id: 2 }]
              : [],
      }),
    },
  } as unknown as PayloadRequest
  const { readUnit, units } = await indexAresFolder(req, directory)
  const { inputs, digest } = await readUnit(units[1])
  const taxonomy = { subject: 'Biology', grade: 10 }
  const choices = { destinations: {}, replace: [], replaceAll: false, taxonomy: [taxonomy] }
  const created = { ...taxonomy, subjectId: 1, subjectGradeId: 2, newSubject: true }
  const checked = await checkAresUpload(req, inputs, digest, choices, { folder: true })
  expect(checked.report.missing).toMatchObject([{ ...taxonomy, newSubject: true }])
  taxonomyExists = true
  const external = await checkAresUpload(req, inputs, digest, choices, { folder: true })
  expect(external.report.checkToken).not.toBe(checked.report.checkToken)
  const own = await checkAresUpload(req, inputs, digest, choices, {
    folder: true,
    createdHere: new Map([[taxonomyKey(taxonomy), created]]),
  })
  expect(own.report.checkToken).toBe(checked.report.checkToken)
  expect(own.ctx.locks.grades).toContain(created.subjectGradeId)
})

it('checks a presentation and its companions with the incoming plan chosen in another unit', async () => {
  const out = join(root, 'grade')
  await makeFullGrade({ out, units: 2, lessons: 2, pictureMb: 0.55, seed: 'destination' })
  const file = join(out, 'Biology/SS99.1_Synthetic_Cell_Structure_1/L1.spec.json')
  const spec = JSON.parse(await readFile(file, 'utf8'))
  spec.lesson_title_short = 'A title without an automatic match'
  spec.unit_map_titles = [spec.lesson_title_short]
  await writeFile(file, JSON.stringify(spec))
  const targetFolder = join(out, 'Biology/SS99.2_Synthetic_Cell_Structure_2')
  await rm(join(targetFolder, 'L1.spec.json'))
  await rm(join(targetFolder, 'L1.aids.json'))
  await rm(join(targetFolder, 'art'), { recursive: true })
  const req = {
    payload: {
      find: async ({ collection }: { collection: string }) => ({
        docs: ['subjects', 'subject-grades'].includes(collection) ? [{ id: 1 }] : [],
      }),
    },
  } as unknown as PayloadRequest
  const index = await indexAresFolder(req, out)
  const [first, second] = index.units
  const presentation = first.files.find(({ path }) => path.endsWith('L1.spec.json'))!
  expect(presentation).toMatchObject({ kind: 'lesson-deck' })
  const target = second.files.find(({ kind }) => kind === 'lesson-plan')!
  const choices = {
    destinations: { [presentation.id]: { plan: target.plan!.id, lesson: 1 } },
    replace: [],
    replaceAll: false,
  }
  const regrouped = index.unitsFor(choices.destinations)
  expect(regrouped).toHaveLength(1)
  const { inputs, digest } = await index.readUnit(regrouped[0])
  const { report } = await checkAresUpload(req, inputs, digest, choices, { folder: true })
  expect(report.rows.filter(({ status }) => status !== 'new')).toEqual([])
  expect(report.rows.find(({ id }) => id === presentation.id)?.requires).toEqual([target.id])
})

it('groups a renamed presentation and aids with the unit matched by lesson ID alone', async () => {
  const directory = join(root, 'grade')
  await makeFullGrade({ out: directory, units: 2, lessons: 2, pictureMb: 0.55, seed: 'id' })
  const unit = join(directory, 'Biology/SS99.2_Synthetic_Cell_Structure_2')
  const bundle = JSON.parse(
    await readFile(join(unit, 'Biology_Synthetic_Cell_Structure_2_data.json'), 'utf8'),
  )
  const spec = JSON.parse(await readFile(join(unit, 'L1.spec.json'), 'utf8'))
  spec.lessonId = bundle.LESSONS[0].lessonId
  spec.unit_map_titles = ['A different title']
  const remote = join(directory, 'Moved')
  await mkdir(remote)
  await rename(join(unit, 'L1.spec.json'), join(remote, 'lesson.presentation'))
  await writeFile(join(remote, 'lesson.presentation'), JSON.stringify(spec))
  await rename(join(unit, 'L1.aids.json'), join(remote, 'lesson.aids.json'))

  const req = {
    payload: {
      find: async ({ collection }: { collection: string }) => ({
        docs: ['subjects', 'subject-grades'].includes(collection) ? [{ id: 1 }] : [],
      }),
    },
  } as unknown as PayloadRequest
  const folder = await indexAresFolder(req, directory)
  expect(folder.units).toHaveLength(2)
  const target = folder.units.find(({ label }) => label.startsWith(bundle.META.unitId))!
  const { inputs, digest } = await folder.readUnit(target)
  const { report } = await checkAresUpload(
    req,
    inputs,
    digest,
    { destinations: {}, replace: [], replaceAll: false },
    { folder: true },
  )
  expect(report.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ file: 'Moved/lesson.presentation', status: 'new' }),
      expect.objectContaining({ file: 'Moved/lesson.aids.json', status: 'new' }),
    ]),
  )
  expect(report.rows.every(({ status }) => status === 'new')).toBe(true)
})
