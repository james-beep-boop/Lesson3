/**
 * Issue 653: the all-presentations ZIP never holds the whole set in memory. It is built one
 * presentation at a time straight into the artifact cache (`zipStream` + `putArtifactStream`) and
 * served from the cache as a stream (`openArtifact`).
 */
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { zipStream } from '../../src/endpoints/downloadPlanDecks'
import { PdfConversionError } from '../../src/generator/docxToPdf'

const collect = async (stream: Readable) => {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

describe('zipStream', () => {
  it('asks for each presentation only after the one before it is written, in order', async () => {
    const log: string[] = []
    let alive = 0
    let mostAlive = 0
    const entries = [1, 9, 3].map((lesson) => ({
      name: `L${lesson}_Slides.pptx`,
      date: new Date('2026-12-07T00:00:00Z'),
      bytes: async () => {
        log.push(`start ${lesson}`)
        mostAlive = Math.max(mostAlive, ++alive)
        await new Promise((resolve) => setTimeout(resolve, 5))
        alive--
        log.push(`end ${lesson}`)
        return Buffer.alloc(100_000, lesson)
      },
    }))

    const stream = zipStream(entries)
    expect(log).toEqual([]) // nothing is rendered until the stream is read
    const zip = await JSZip.loadAsync(await collect(stream))

    expect(log).toEqual(['start 1', 'end 1', 'start 9', 'end 9', 'start 3', 'end 3'])
    expect(mostAlive).toBe(1)
    expect(Object.keys(zip.files)).toEqual(['L1_Slides.pptx', 'L9_Slides.pptx', 'L3_Slides.pptx'])
    const nine = await zip.file('L9_Slides.pptx')!.async('nodebuffer')
    expect(nine.equals(Buffer.alloc(100_000, 9))).toBe(true)
  })

  it('fails with the failed presentation’s own error and asks for nothing after it', async () => {
    const failure = new PdfConversionError('LibreOffice gave up')
    const later = vi.fn(async () => Buffer.from('never'))
    const stream = zipStream([
      { name: 'a.pdf', date: new Date(0), bytes: async () => Buffer.from('%PDF-') },
      { name: 'b.pdf', date: new Date(0), bytes: () => Promise.reject(failure) },
      { name: 'c.pdf', date: new Date(0), bytes: later },
    ])
    await expect(collect(stream)).rejects.toBe(failure)
    expect(later).not.toHaveBeenCalled()
  })

  it('starts nothing before it is read, so a failure at once reaches a reader that comes later', async () => {
    const failure = new Error('cannot be built')
    const bytes = vi.fn(() => Promise.reject(failure))
    const stream = zipStream([{ name: 'a.pdf', date: new Date(0), bytes }])
    // The cache makes its folder before it reads the stream.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(bytes).not.toHaveBeenCalled()
    await expect(collect(stream)).rejects.toBe(failure)
  })
})

describe('streamed artifact cache entries', () => {
  let cacheDir: string
  let priorCacheDir: string | undefined

  beforeEach(async () => {
    priorCacheDir = process.env.ARTIFACT_CACHE_DIR
    cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lesson3-artifact-stream-'))
    process.env.ARTIFACT_CACHE_DIR = cacheDir
    vi.resetModules()
  })

  afterEach(async () => {
    if (priorCacheDir === undefined) delete process.env.ARTIFACT_CACHE_DIR
    else process.env.ARTIFACT_CACHE_DIR = priorCacheDir
    delete process.env.ARTIFACT_CACHE_MAX_BYTES
    await fs.rm(cacheDir, { recursive: true, force: true })
  })

  it.each([
    ['a stream', 'putArtifactStream'],
    ['bytes', 'putArtifact'],
  ] as const)(
    'refuses %s larger than the whole cache, keeping what was there, and stores one that fits',
    async (_, put) => {
      process.env.ARTIFACT_CACHE_MAX_BYTES = '1000'
      const cache = await import('../../src/generator/artifactCache')
      const store = (key: string, bytes: Buffer) =>
        put === 'putArtifact'
          ? cache.putArtifact(key, bytes)
          : cache.putArtifactStream(key, Readable.from([bytes]))
      await cache.putArtifact('other', Buffer.alloc(10))

      const error = await store('zip', Buffer.alloc(1001)).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(cache.ArtifactTooLargeError)
      expect(await cache.openArtifact('zip')).toBeNull()
      expect(await cache.hasArtifact('other')).toBe(true) // nothing was evicted for it
      expect((await fs.readdir(cacheDir)).filter((name) => name.endsWith('.tmp'))).toEqual([])

      await store('zip', Buffer.alloc(990))
      expect((await cache.openArtifact('zip'))?.size).toBe(990)
    },
  )

  it('stores a stream and opens it again as a stream with its size; a miss is null', async () => {
    const { openArtifact, putArtifactStream } = await import('../../src/generator/artifactCache')
    expect(await openArtifact('zip')).toBeNull()

    const bytes = Buffer.alloc(300_000, 7)
    await putArtifactStream('zip', Readable.from([bytes.subarray(0, 1000), bytes.subarray(1000)]))
    const opened = await openArtifact('zip')
    expect(opened?.size).toBe(bytes.length)
    expect((await collect(opened!.stream)).equals(bytes)).toBe(true)
  })

  it('keeps nothing when the stream fails part-way', async () => {
    const { openArtifact, putArtifactStream } = await import('../../src/generator/artifactCache')
    const broken = Readable.from(
      (async function* () {
        yield Buffer.from('partial')
        throw new Error('render failed')
      })(),
    )
    await expect(putArtifactStream('zip', broken)).rejects.toThrow('render failed')
    expect(await openArtifact('zip')).toBeNull()
    expect(await fs.readdir(cacheDir)).toEqual([])
  })

  it('an opened entry still reads in full after eviction removes its file', async () => {
    const { openArtifact, putArtifact } = await import('../../src/generator/artifactCache')
    await putArtifact('zip', Buffer.from('the whole archive'))
    const opened = await openArtifact('zip')
    for (const name of await fs.readdir(cacheDir)) await fs.unlink(path.join(cacheDir, name))
    expect((await collect(opened!.stream)).toString()).toBe('the whole archive')
  })
})
