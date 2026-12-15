/**
 * Check the internet on the Update page (issue 897): a lost connection is a normal answer, said
 * plainly with a 200, never a failure.
 */
import { expect, it } from 'vitest'

import { NO_INTERNET_TODAY, onlineCheckAnswer } from '../../src/endpoints/updateJobs'

const status = { busy: false, backupsOK: true, past: [] }

it('answers no internet with a plain message and nothing found', () => {
  expect(onlineCheckAnswer({ result: 'network', candidates: [], status })).toEqual({
    candidates: [],
    message: NO_INTERNET_TODAY,
  })
  expect(NO_INTERNET_TODAY).toMatch(/^Couldn't reach the internet today\./)
  expect(NO_INTERNET_TODAY).not.toMatch(/error|fail/i)
})

it('passes on the online version when the internet answered', () => {
  const online = {
    version: 'v1.3',
    at: '2026-12-14T12:00:00Z',
    bundleBytes: 120_000,
    estimateBytes: 800_000_000,
  }
  expect(onlineCheckAnswer({ result: 'ok', candidates: [], online, status })).toEqual({
    candidates: [],
    online,
  })
})
