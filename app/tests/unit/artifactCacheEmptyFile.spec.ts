import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mark's v1.29 power-cut test (coordination #297): a cut soon after a prepared file was stored left
// its name with 0 bytes. Every reader accepted it, so a download "succeeded" with an empty file and
// nothing ever made it again.

let cacheDir: string
let priorCacheDir: string | undefined

beforeEach(async () => {
  priorCacheDir = process.env.ARTIFACT_CACHE_DIR
  cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lesson3-artifact-empty-'))
  process.env.ARTIFACT_CACHE_DIR = cacheDir
  vi.resetModules()
})

afterEach(async () => {
  if (priorCacheDir === undefined) delete process.env.ARTIFACT_CACHE_DIR
  else process.env.ARTIFACT_CACHE_DIR = priorCacheDir
  vi.restoreAllMocks()
  await fs.rm(cacheDir, { recursive: true, force: true })
})

/** What a power cut left: the entry's name, with no bytes. */
async function leaveEmptyEntry(key: string) {
  const hash = createHash('sha256').update(key).digest('hex')
  await fs.writeFile(path.join(cacheDir, `${hash}.bin`), '')
}

const text = async (stream: Readable) => {
  let out = ''
  for await (const chunk of stream) out += String(chunk)
  return out
}

describe('an empty cache file is a miss', () => {
  it('is not ready, not served, and not opened', async () => {
    await leaveEmptyEntry('cut')
    const cache = await import('../../src/generator/artifactCache')

    expect(await cache.hasArtifact('cut')).toBe(false)
    expect(await cache.getArtifact('cut')).toBeNull()
    expect(await cache.getArtifact('cut', true)).toBeNull()
    expect(await cache.getArtifactMetadata('cut')).toBeNull()
    expect(await cache.openArtifact('cut')).toBeNull()
  })

  it('is replaced by the next write, which every reader then sees', async () => {
    await leaveEmptyEntry('cut')
    const cache = await import('../../src/generator/artifactCache')

    await cache.putArtifact('cut', Buffer.from('pdf bytes'))

    expect(await cache.hasArtifact('cut')).toBe(true)
    expect(String(await cache.getArtifact('cut'))).toBe('pdf bytes')
    const opened = await cache.openArtifact('cut')
    expect(opened?.size).toBe(9)
    expect(await text(opened!.stream)).toBe('pdf bytes')
  })

  it('leaves a missing entry a plain miss', async () => {
    const cache = await import('../../src/generator/artifactCache')

    expect(await cache.hasArtifact('never')).toBe(false)
    expect(await cache.getArtifact('never')).toBeNull()
    expect(await cache.openArtifact('never')).toBeNull()
  })
})

describe('a stored file is on disk before its name', () => {
  it('syncs the temp file before the rename and the folder after it, for a buffer and for a stream', async () => {
    const order: string[] = []
    const realOpen = fs.open
    vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await realOpen(...args)
      const realSync = handle.sync.bind(handle)
      handle.sync = async () => {
        const file = String(args[0])
        order.push(
          `sync ${file.endsWith('.tmp') ? 'tmp' : file === process.env.ARTIFACT_CACHE_DIR ? 'folder' : 'other'}`,
        )
        return realSync()
      }
      return handle
    })
    const realRename = fs.rename
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      order.push('rename')
      return realRename(from, to)
    })
    const cache = await import('../../src/generator/artifactCache')

    await cache.putArtifact('buffer', Buffer.from('a'))
    await cache.putArtifactStream('stream', Readable.from([Buffer.from('b')]))

    expect(order).toEqual([
      'sync tmp',
      'rename',
      'sync folder',
      'sync tmp',
      'rename',
      'sync folder',
    ])
  })

  it('syncs a prepared batch before publishing it', async () => {
    const synced: string[] = []
    const realOpen = fs.open
    vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await realOpen(...args)
      const realSync = handle.sync.bind(handle)
      handle.sync = async () => {
        synced.push(String(args[0]))
        return realSync()
      }
      return handle
    })
    const cache = await import('../../src/generator/artifactCache')

    const stored = await cache.prewarmArtifacts(10, async () => {
      await cache.putArtifact('pptx', Buffer.from('pptx'))
      await cache.putArtifact('pdf', Buffer.from('pdf'))
    })

    expect(stored).toBe(true)
    expect(synced.filter((file) => file.endsWith('.tmp'))).toHaveLength(2)
    expect(synced.filter((file) => file === process.env.ARTIFACT_CACHE_DIR)).toHaveLength(2)
    expect(await cache.hasArtifact('pptx')).toBe(true)
    expect(await cache.hasArtifact('pdf')).toBe(true)
  })
})
