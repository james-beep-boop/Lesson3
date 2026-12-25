/**
 * Check the internet on the Update page (issue 897): a lost connection is a normal answer, said
 * plainly with a 200, never a failure, and says when the server last got through.
 */
import { mkdtemp, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { NO_INTERNET_TODAY, onlineCheckAnswer } from '../../src/endpoints/updateJobs'

const status = { busy: false, backupsOK: true, past: [] }
const noInternet = { result: 'network', candidates: [], status }
const online = {
  version: 'v1.3',
  at: '2026-12-14T12:00:00Z',
  bundleBytes: 120_000,
  estimateBytes: 800_000_000,
}
const reached = { result: 'ok', candidates: [], online, status }

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'update-check-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', dir)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

it('answers no internet with a plain message and nothing found', async () => {
  expect(await onlineCheckAnswer(noInternet)).toEqual({
    candidates: [],
    message: NO_INTERNET_TODAY,
  })
  expect(NO_INTERNET_TODAY).toMatch(/^Couldn't reach the internet today\./)
  expect(NO_INTERNET_TODAY).not.toMatch(/error|fail/i)
})

it('passes on the online version when the internet answered', async () => {
  expect(await onlineCheckAnswer(reached)).toEqual({ candidates: [], online })
})

it.each([
  [3 * 24, '3 days'],
  [5, '5 hours'],
  [0.5, 'less than an hour'],
])(
  'after a check that got through %s hours ago, says "Last checked %s ago"',
  async (hours, words) => {
    await onlineCheckAnswer(reached)
    const file = join(dir, 'update', 'last-online-check')
    const then = new Date(Date.now() - hours * 3_600_000 - 60_000)
    await utimes(file, then, then)
    expect(await onlineCheckAnswer(noInternet)).toEqual({
      candidates: [],
      message: `Last checked ${words} ago. ${NO_INTERNET_TODAY}`,
    })
    // A check that did not get through leaves the last good time as it was.
    expect((await stat(file)).mtime.getTime()).toBe(then.getTime())
  },
)
