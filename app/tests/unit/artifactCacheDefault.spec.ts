/**
 * The artifact cache's size ceiling: 8 GiB by default, so a new school keeps a full grade of prepared
 * files (about 6.5 GB). An explicit `ARTIFACT_CACHE_MAX_BYTES` in `.env` still wins.
 */
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let dir: string
beforeEach(async () => {
  vi.resetModules()
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lesson3-cache-default-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', dir)
  delete process.env.ARTIFACT_CACHE_MAX_BYTES
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await fs.rm(dir, { recursive: true, force: true })
})

it('defaults the cache ceiling to 8 GiB when ARTIFACT_CACHE_MAX_BYTES is unset', async () => {
  const { artifactCacheUsage } = await import('../../src/generator/artifactCache')
  expect((await artifactCacheUsage()).maxBytes).toBe(8 * 1024 * 1024 * 1024)
})

it('uses ARTIFACT_CACHE_MAX_BYTES from the environment when it is set', async () => {
  vi.stubEnv('ARTIFACT_CACHE_MAX_BYTES', '1073741824')
  const { artifactCacheUsage } = await import('../../src/generator/artifactCache')
  expect((await artifactCacheUsage()).maxBytes).toBe(1073741824)
})
