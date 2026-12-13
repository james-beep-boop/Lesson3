/**
 * Checking one unit holds a bounded amount in memory: documents and pictures stay on disk until
 * they are written, and the rest of a unit has a budget (#819). JSON is counted by content.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import type { PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { makeFullGrade } from '../../scripts/make-full-grade'
import { indexAresFiles, type AresFileSource } from '../../src/ingest/aresUpload/folder'

// No database: the server holds no lesson plans yet.
vi.mock('../../src/ingest/aresUpload/plans', async (original) => ({
  ...(await original<typeof import('../../src/ingest/aresUpload/plans')>()),
  loadOfficialPlans: async () => [],
}))
// A small budget keeps the test small. The real one is 256 MB.
vi.mock('../../src/ingest/aresUpload/limits', async (original) => ({
  ...(await original<typeof import('../../src/ingest/aresUpload/limits')>()),
  MAX_ARES_UNIT_BYTES: 1024 * 1024,
}))

const req = {} as PayloadRequest
let root: string
let unitFolder: string
let prefix: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'ares-unit-memory-'))
  await makeFullGrade({
    out: join(root, 'grade'),
    units: 1,
    lessons: 2,
    pictureMb: 0.05,
    seed: 'unit-memory',
  })
  unitFolder = 'Biology/SS99.1_Synthetic_Cell_Structure_1'
  prefix = 'Biology_Synthetic_Cell_Structure_1'
}, 60_000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

async function listFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
}

async function folderSource(directory: string): Promise<AresFileSource> {
  return {
    set: directory,
    names: await listFiles(directory),
    read: async (name, max) => {
      const bytes = await readFile(join(directory, name))
      if (bytes.length > max) throw new Error('too large')
      return bytes
    },
  }
}

const pdf = (bytes: number, fill = 1) =>
  Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(bytes, fill)])

describe('memory for one unit', () => {
  it('keeps Word and PDF documents on disk, however many one unit has', async () => {
    const grade = join(root, 'grade')
    // Together they are well over the unit's budget. Each is within the per-file limit.
    const documents = ['L1_StudentMaterials', 'L2_StudentMaterials', 'AssessmentMaterials'].map(
      (kind) => `${unitFolder}/${prefix}_${kind}.pdf`,
    )
    for (const name of documents) await writeFile(join(grade, name), pdf(600 * 1024))
    try {
      const index = await indexAresFiles(req, await folderSource(grade), { listUnknown: true })
      expect(index.units).toHaveLength(1)
      const { inputs } = await index.readUnit(index.units[0])
      const held = inputs.filter(({ path }) => documents.includes(path))
      expect(held.map(({ path }) => path).sort()).toEqual([...documents].sort())
      for (const input of held) {
        expect(input.error).toBeUndefined()
        expect(input.bytes).toHaveLength(0)
        expect(input.document?.size).toBe(pdf(600 * 1024).length)
      }
      // Read when written, and only if the file has not changed since it was checked.
      expect(await held[0].document!.read()).toEqual(pdf(600 * 1024))
      await writeFile(join(grade, held[0].path), pdf(600 * 1024, 2))
      await expect(held[0].document!.read()).rejects.toThrow('may have changed')
    } finally {
      for (const name of documents) await rm(join(grade, name))
    }
  })

  it('refuses a unit whose other files are too large to check together', async () => {
    const grade = join(root, 'grade')
    const extras = ['notes/a.bin', 'notes/b.mp4', 'c.pptx'].map((name) => `${unitFolder}/${name}`)
    await mkdir(join(grade, unitFolder, 'notes'))
    for (const name of extras) await writeFile(join(grade, name), Buffer.alloc(400 * 1024, 3))
    try {
      const index = await indexAresFiles(req, await folderSource(grade), { listUnknown: true })
      expect(index.units).toHaveLength(1)
      const unit = index.units[0]
      expect(unit.files.map(({ path }) => path)).toEqual(expect.arrayContaining(extras))
      await expect(index.readUnit(unit)).rejects.toThrow(
        `The files for ${unit.label} are too large to check together: more than 1 MB besides pictures and Word or PDF documents.`,
      )
      // Without them, the same unit is within its budget.
      await expect(
        index.readUnit({ files: unit.files.filter(({ path }) => !extras.includes(path)) }),
      ).resolves.toBeDefined()
    } finally {
      await rm(join(grade, unitFolder, 'notes'), { recursive: true, force: true })
      await rm(join(grade, unitFolder, 'c.pptx'), { force: true })
    }
  })
})

describe('counting JSON files', () => {
  function memorySource(files: Record<string, string | Buffer>): AresFileSource {
    return {
      set: 'zip-0',
      names: Object.keys(files),
      read: async (name) => Buffer.from(files[name]),
    }
  }
  const json = '{"note":"not an ARES file"}'

  it('counts JSON objects under any name against the limit', async () => {
    const members = {
      'no-extension': json,
      'list.txt': json,
      'upper.JSON': json,
      'spaced.dat': `﻿ \n\t${json}`,
    }
    for (const [name, contents] of Object.entries(members)) {
      // Two ordinary JSON files fill the limit; one more object under any name passes it.
      const source = memorySource({ 'a.json': json, 'b.json': json, [name]: contents })
      await expect(indexAresFiles(req, source, { maxJsonFiles: 2 })).rejects.toThrow(
        'Choose up to 2 JSON files at a time.',
      )
      await expect(indexAresFiles(req, source, { maxJsonFiles: 3 })).resolves.toBeDefined()
    }
  })

  it('does not count other files, or count again when a unit is read', async () => {
    const source = memorySource({
      'a.json': json,
      'b.txt': json,
      'array.dat': '[1, 2]',
      'notes.txt': 'plain words',
      'picture.png': Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    })
    const index = await indexAresFiles(req, source, { listUnknown: true, maxJsonFiles: 2 })
    for (const unit of index.units) await expect(index.readUnit(unit)).resolves.toBeDefined()
  })
})
