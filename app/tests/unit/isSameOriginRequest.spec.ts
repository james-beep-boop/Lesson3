import type { PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'

import { isSameOriginRequest } from '../../src/endpoints/respond'

function request(headers: Record<string, string> = {}) {
  const requestHeaders = new Headers({ host: 'school.example', ...headers })
  return {
    protocol: 'http:',
    headers: requestHeaders,
    payload: { config: { serverURL: 'https://school.example' } },
  } as unknown as PayloadRequest
}

describe('isSameOriginRequest', () => {
  it('accepts same-origin Fetch Metadata and rejects cross-site even with a matching Origin', () => {
    expect(isSameOriginRequest(request({ 'sec-fetch-site': 'same-origin' }))).toBe(true)
    expect(
      isSameOriginRequest(
        request({ 'sec-fetch-site': 'cross-site', origin: 'http://school.example' }),
      ),
    ).toBe(false)
  })

  it('allows no Fetch Metadata with a missing or browser Host-matching Origin', () => {
    expect(isSameOriginRequest(request())).toBe(true)
    expect(isSameOriginRequest(request({ origin: 'http://school.example' }))).toBe(true)
  })

  it('allows the configured server URL and rejects a foreign Origin', () => {
    expect(isSameOriginRequest(request({ origin: 'https://school.example' }))).toBe(true)
    expect(isSameOriginRequest(request({ origin: 'https://foreign.example' }))).toBe(false)
  })
})
