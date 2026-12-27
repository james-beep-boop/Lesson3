/**
 * Issue 958: Manage → System's "Temporary document storage" row lists the cache folder and reads the
 * size of every file in it, and Manage asked for it on every Site Administrator view. One measurement
 * is now reused for 60 s; a failed one is not kept.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const usage = vi.fn()
vi.mock('@/generator/artifactCache', () => ({
  artifactCacheUsage: () => usage(),
  hasPrewarmSkippedForCapacity: () => false,
}))

const { ARTIFACT_USAGE_TTL_MS, collectSystemFacts } = await import('@/lib/systemFacts')

const cacheRow = async () => (await collectSystemFacts()).find((f) => f.key === 'artifactCache')!

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-19T08:00:00Z'))
  // The PDF engine probe is not under test; an unreachable one answers at once.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Promise.reject(new Error('offline'))),
  )
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('measures the cache once a minute, and again after a failure', async () => {
  const MB = 1_048_576
  const CAP = 8192 * MB // the default 8 GiB cap, shown as whole megabytes
  usage.mockResolvedValueOnce({ usedBytes: 10 * MB, maxBytes: CAP })
  expect((await cacheRow()).value).toBe('10 MB used of 8192 MB')
  vi.setSystemTime(Date.now() + ARTIFACT_USAGE_TTL_MS - 1)
  expect((await cacheRow()).value).toBe('10 MB used of 8192 MB')
  expect(usage).toHaveBeenCalledTimes(1)

  vi.setSystemTime(Date.now() + 1)
  usage.mockRejectedValueOnce(new Error('Cannot read the cache directory'))
  expect((await cacheRow()).status).toBe('unknown')
  usage.mockResolvedValueOnce({ usedBytes: 20 * MB, maxBytes: CAP })
  expect((await cacheRow()).value).toBe('20 MB used of 8192 MB')
  expect(usage).toHaveBeenCalledTimes(3)
})
