import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Issue 1054: an update that changes the render versions empties the prepared documents at start-up.
let cacheDir: string
let priorCacheDir: string | undefined

beforeEach(async () => {
  priorCacheDir = process.env.ARTIFACT_CACHE_DIR
  cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lesson3-render-stamp-'))
  process.env.ARTIFACT_CACHE_DIR = cacheDir
  vi.resetModules()
})

afterEach(async () => {
  if (priorCacheDir === undefined) delete process.env.ARTIFACT_CACHE_DIR
  else process.env.ARTIFACT_CACHE_DIR = priorCacheDir
  vi.restoreAllMocks()
  await fs.rm(cacheDir, { recursive: true, force: true })
})

const stampFile = () => path.join(cacheDir, 'render-versions.stamp')

async function fillCache() {
  await fs.writeFile(path.join(cacheDir, 'a.bin'), 'old docx')
  await fs.writeFile(path.join(cacheDir, 'b.bin'), 'old pdf')
  await fs.mkdir(path.join(cacheDir, 'supporting-files', 'grade-7'), { recursive: true })
  await fs.writeFile(path.join(cacheDir, 'supporting-files', 'kept.bin'), 'upload')
  await fs.writeFile(path.join(cacheDir, 'supporting-files', 'grade-7', 'sheet.pdf'), 'upload')
}

async function remaining() {
  return (await fs.readdir(cacheDir, { recursive: true })).map(String).sort()
}

const supportingFiles = [
  'supporting-files',
  path.join('supporting-files', 'grade-7'),
  path.join('supporting-files', 'grade-7', 'sheet.pdf'),
  path.join('supporting-files', 'kept.bin'),
]

describe('clearArtifactsForNewRender', () => {
  it('deletes nothing when the stamp matches the current render versions', async () => {
    await fillCache()
    await fs.writeFile(stampFile(), 'generator 14, deck 14')
    const { clearArtifactsForNewRender } = await import('../../src/generator/artifactCache')

    expect(await clearArtifactsForNewRender('generator 14, deck 14')).toBe(false)

    expect(await remaining()).toEqual(
      ['a.bin', 'b.bin', 'render-versions.stamp', ...supportingFiles].sort(),
    )
  })

  it.each([
    ['there is no stamp yet', null],
    ['the generator version changed', 'generator 13, deck 14'],
    ['the deck version changed', 'generator 14, deck 13'],
  ])(
    'empties top-level .bin entries but not supporting-files when %s',
    async (_label, previous) => {
      await fillCache()
      if (previous) await fs.writeFile(stampFile(), previous)
      const { clearArtifactsForNewRender } = await import('../../src/generator/artifactCache')

      expect(await clearArtifactsForNewRender('generator 14, deck 14')).toBe(true)

      expect(await remaining()).toEqual(['render-versions.stamp', ...supportingFiles].sort())
      expect(await fs.readFile(stampFile(), 'utf8')).toBe('generator 14, deck 14')
      // The next start with the same versions leaves newly prepared copies alone.
      await fs.writeFile(path.join(cacheDir, 'new.bin'), 'new docx')
      expect(await clearArtifactsForNewRender('generator 14, deck 14')).toBe(false)
      expect(await fs.readFile(path.join(cacheDir, 'new.bin'), 'utf8')).toBe('new docx')
    },
  )

  it('creates a missing cache folder and writes the stamp', async () => {
    await fs.rm(cacheDir, { recursive: true, force: true })
    const { clearArtifactsForNewRender } = await import('../../src/generator/artifactCache')

    expect(await clearArtifactsForNewRender('generator 14, deck 14')).toBe(true)
    expect(await fs.readFile(stampFile(), 'utf8')).toBe('generator 14, deck 14')
  })

  it('throws and leaves the old stamp when a delete fails, so the next start tries again', async () => {
    await fillCache()
    await fs.writeFile(stampFile(), 'generator 13, deck 14')
    vi.spyOn(fs, 'unlink').mockRejectedValueOnce(
      Object.assign(new Error('permission denied'), { code: 'EACCES' }),
    )
    const { clearArtifactsForNewRender } = await import('../../src/generator/artifactCache')

    await expect(clearArtifactsForNewRender('generator 14, deck 14')).rejects.toThrow(
      'permission denied',
    )
    expect(await fs.readFile(stampFile(), 'utf8')).toBe('generator 13, deck 14')
  })
})

describe('start-up wiring', () => {
  it('runs in onInit with both render versions, warns on failure, before the warm job', async () => {
    const { readFileSync } = await import('node:fs')
    const config = readFileSync(new URL('../../src/payload.config.ts', import.meta.url), 'utf8')
    const onInit = config.slice(config.indexOf('onInit: async'))
    const clear = onInit.indexOf('await clearArtifactsForNewRender(')
    expect(clear).toBeGreaterThan(-1)
    const call = onInit.slice(clear, onInit.indexOf('enqueueWarmLessonPlans(payload)'))
    expect(call).toContain('${GENERATOR_RENDER_VERSION}')
    expect(call).toContain('${DECK_RENDER_VERSION}')
    expect(call).toMatch(/\.catch\(\(err\) =>\s+payload\.logger\.warn\(/)
  })
})
