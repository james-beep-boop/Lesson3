/** The on-disk ZIP reader for ZIPs sent in parts: entry by entry, with the zip-bomb checks. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { openZipFile, type ZipFileLimits } from '../../src/ingest/aresUpload/zipFile'
import { storedZip } from '../helpers/storedZip'

const limits: ZipFileLimits = {
  maxEntries: 20,
  maxFiles: 10,
  maxExpandedBytes: 10 * 1024 * 1024,
  tooManyFiles: 'Too many files.',
  expandedTooLarge: 'Expands too far.',
}
const unreadable = 'Cannot read ZIP archive (invalid, corrupt, or encrypted)'

let directory: string
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ares-zip-file-'))
})
afterAll(async () => {
  await rm(directory, { recursive: true, force: true })
})

let count = 0
async function save(bytes: Buffer) {
  const path = join(directory, `${++count}.zip`)
  await writeFile(path, bytes)
  return path
}

async function readAll(path: string, options = limits) {
  const zip = await openZipFile(path, options)
  try {
    return Object.fromEntries(
      await Promise.all(
        zip.entries.map(async (entry) => [entry.name, await zip.read(entry, 1024 ** 3)] as const),
      ),
    )
  } finally {
    await zip.close()
  }
}

/** The offset of the first central directory record. */
const centralRecord = (bytes: Buffer) => bytes.indexOf(Buffer.from([0x50, 0x4b, 1, 2]))

describe('openZipFile', () => {
  it('reads stored and compressed files one at a time and skips folders', async () => {
    const text = 'lesson '.repeat(10_000)
    const zip = new JSZip()
      .file('plans/plan.json', text, { compression: 'DEFLATE' })
      .file('plans/picture.jpg', Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]), {
        compression: 'STORE',
      })
    zip.folder('empty')
    const path = await save(await zip.generateAsync({ type: 'nodebuffer' }))
    const opened = await openZipFile(path, limits)
    expect(opened.expandedBytes).toBe(text.length + 6)
    await opened.close()
    const files = await readAll(path)
    expect(Object.keys(files).sort()).toEqual(['plans/picture.jpg', 'plans/plan.json'])
    expect(files['plans/plan.json'].toString()).toBe(text)
  })

  it('reads ZIP64 sizes, offsets and end records', async () => {
    const files = [
      { name: 'a.json', data: Buffer.from('{"a":1}') },
      { name: 'folder/b.txt', data: Buffer.from('second file') },
    ]
    const plain = await readAll(await save(storedZip(files)))
    const zip64 = await readAll(await save(storedZip(files, true)))
    expect(zip64).toEqual(plain)
    expect(zip64['folder/b.txt'].toString()).toBe('second file')
  })

  it('refuses too many entries, too many files and too many expanded bytes', async () => {
    const many = new JSZip()
    for (let i = 0; i < 11; i++) many.file(`${i}.json`, '{}')
    const manyPath = await save(await many.generateAsync({ type: 'nodebuffer' }))
    await expect(openZipFile(manyPath, limits)).rejects.toThrow('Too many files.')
    await expect(openZipFile(manyPath, { ...limits, maxEntries: 5 })).rejects.toThrow(
      'Too many ZIP entries (max 5)',
    )
    const big = await save(
      await new JSZip()
        .file('a.bin', Buffer.alloc(6 * 1024 * 1024), { compression: 'DEFLATE' })
        .file('b.bin', Buffer.alloc(6 * 1024 * 1024), { compression: 'DEFLATE' })
        .generateAsync({ type: 'nodebuffer' }),
    )
    await expect(openZipFile(big, limits)).rejects.toThrow('Expands too far.')
  })

  it('stops inflating a file that is longer than its declared size', async () => {
    const bytes = await new JSZip()
      .file('bomb.bin', Buffer.alloc(8 * 1024 * 1024), { compression: 'DEFLATE' })
      .generateAsync({ type: 'nodebuffer' })
    // Declare 1 KB in the central directory.
    bytes.writeUInt32LE(1024, centralRecord(bytes) + 24)
    const zip = await openZipFile(await save(bytes), limits)
    try {
      expect(zip.expandedBytes).toBe(1024)
      await expect(zip.read(zip.entries[0], 1024 ** 3)).rejects.toThrow(unreadable)
    } finally {
      await zip.close()
    }
  })

  it('refuses a damaged file, a file over its limit, duplicates and encryption', async () => {
    const bytes = storedZip([{ name: 'a.json', data: Buffer.from('{"a":1}') }])
    const damaged = Buffer.from(bytes)
    damaged.writeUInt32LE(0, centralRecord(damaged) + 16)
    const zip = await openZipFile(await save(damaged), limits)
    try {
      await expect(zip.read(zip.entries[0], 100)).rejects.toThrow(unreadable)
      await expect(zip.read(zip.entries[0], 3)).rejects.toThrow('This file is too large.')
    } finally {
      await zip.close()
    }
    const twice = storedZip([
      { name: 'a.json', data: Buffer.from('1') },
      { name: 'a.json', data: Buffer.from('2') },
    ])
    await expect(openZipFile(await save(twice), limits)).rejects.toThrow(unreadable)
    const encrypted = Buffer.from(bytes)
    encrypted.writeUInt16LE(0x801, centralRecord(encrypted) + 8)
    await expect(openZipFile(await save(encrypted), limits)).rejects.toThrow(unreadable)
    await expect(openZipFile(await save(Buffer.from('not a zip')), limits)).rejects.toThrow(
      unreadable,
    )
  })
})
