/**
 * A ZIP sent in parts is indexed from disk with the folder import's code, so web and folder
 * imports of the same files form the same units from the same bytes.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import type { PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { makeFullGrade } from '../../scripts/make-full-grade'
import { indexAresFiles, indexAresFolder } from '../../src/ingest/aresUpload/folder'
import { MAX_ARES_EXPANDED_BYTES } from '../../src/ingest/aresUpload/limits'
import { openZipFile, type ZipFile } from '../../src/ingest/aresUpload/zipFile'

// No database: the server holds no lesson plans yet.
vi.mock('../../src/ingest/aresUpload/plans', async (original) => ({
  ...(await original<typeof import('../../src/ingest/aresUpload/plans')>()),
  loadOfficialPlans: async () => [],
}))

const req = {} as PayloadRequest
let root: string
let zip: ZipFile

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'ares-zip-index-'))
  const out = join(root, 'grade')
  const { archive } = await makeFullGrade({
    out,
    units: 2,
    lessons: 3,
    pictureMb: 0.2,
    seed: 'zip-index',
    withZip: true,
  })
  zip = await openZipFile(archive!.path, {
    maxEntries: 100,
    maxFiles: 100,
    maxExpandedBytes: MAX_ARES_EXPANDED_BYTES,
    tooManyFiles: 'too many',
    expandedTooLarge: 'too large',
  })
}, 60_000)

afterAll(async () => {
  await zip?.close()
  await rm(root, { recursive: true, force: true })
})

function zipSource(file: ZipFile, name: string) {
  const entries = new Map(file.entries.map((entry) => [entry.name, entry]))
  return {
    set: 'zip-0',
    names: [...entries.keys()],
    read: (path: string, max: number) => file.read(entries.get(path)!, max),
    display: (path: string) => `${name}/${path}`,
  }
}

const summary = (index: Awaited<ReturnType<typeof indexAresFolder>>) =>
  index.units.map(({ label, files }) => ({
    label,
    files: files.map(({ id, path, hash, kind, error }) => ({ id, path, hash, kind, error })),
  }))

describe('indexAresFiles over a ZIP on disk', () => {
  it('skips system junk before indexing and counts it once', async () => {
    const ordinary = zipSource(zip, 'grade.zip')
    const junkNames = [
      'unit/__MACOSX/._hidden.json',
      'unit/._L01.spec.json',
      'art/._picture.png',
      '.DS_Store',
      'Thumbs.db',
      'desktop.ini',
    ]
    const junkSource = {
      ...ordinary,
      names: [...ordinary.names, ...junkNames],
      read: (name: string, max: number) => {
        if (junkNames.includes(name)) throw new Error(`Junk file was read: ${name}`)
        return ordinary.read(name, max)
      },
    }
    const clean = await indexAresFiles(req, ordinary)
    const withJunk = await indexAresFiles(req, junkSource)
    expect(summary(withJunk)).toEqual(summary(clean))
    expect(withJunk.systemJunkSkipped).toBe(junkNames.length)
  })

  it('forms the same units from the same bytes as the folder import', async () => {
    const folder = await indexAresFolder(req, join(root, 'grade'))
    const fromZip = await indexAresFiles(req, zipSource(zip, 'grade.zip'))
    expect(summary(fromZip)).toEqual(summary(folder))
    expect(folder.units).toHaveLength(2)
    for (const [i, unit] of fromZip.units.entries()) {
      const zipped = await fromZip.readUnit(unit)
      const original = await folder.readUnit(folder.units[i])
      expect(zipped.digest).toBe(original.digest)
      expect(zipped.inputs.map(({ file }) => file)).toEqual(
        original.inputs.map(({ file }) => `grade.zip/${file}`),
      )
      // Pictures are read only when they are written, from the ZIP or from the folder.
      const pictures = zipped.inputs.filter((input) => input.picture)
      expect(pictures.length).toBeGreaterThan(0)
      for (const { path, picture } of pictures) {
        const same = original.inputs.find((input) => input.path === path)?.picture
        if (!picture || !('read' in picture) || !same || !('read' in same))
          throw new Error(`Expected lazy picture readers for ${path}`)
        // Buffer.equals compares all bytes without walking them as JS object properties.
        expect((await picture.read()).equals(await same.read()), path).toBe(true)
      }
    }
  })

  it('lists files of unknown kinds for the web report and reports progress', async () => {
    const bytes = await new JSZip()
      .file('notes/readme.bin', Buffer.alloc(64, 1))
      .generateAsync({ type: 'nodebuffer' })
    const path = join(root, 'unknown.zip')
    await writeFile(path, bytes)
    const unknown = await openZipFile(path, {
      maxEntries: 10,
      maxFiles: 10,
      maxExpandedBytes: 1024,
      tooManyFiles: 'too many',
      expandedTooLarge: 'too large',
    })
    try {
      const progress: number[] = []
      const folderStyle = await indexAresFiles(req, zipSource(unknown, 'unknown.zip'))
      expect(folderStyle.units).toEqual([])
      const web = await indexAresFiles(req, zipSource(unknown, 'unknown.zip'), {
        listUnknown: true,
        progress: (done) => progress.push(done),
      })
      expect(web.units.flatMap(({ files }) => files.map(({ file }) => file))).toEqual([
        'unknown.zip/notes/readme.bin',
      ])
      expect(progress).toEqual([1])
    } finally {
      await unknown.close()
    }
  })
})
