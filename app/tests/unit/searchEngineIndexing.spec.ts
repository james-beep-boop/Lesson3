/**
 * Search engine indexing switch (`src/lib/searchEngineIndexing.ts`, `src/app/robots.ts`; issue 873).
 *
 * Only the exact string `'1'` lets search engines list the site. `0`, `false`, `no` and the like are
 * truthy strings in JS, so a loose check would invite Google onto a school's sign-in page because
 * someone wrote `SEARCH_ENGINE_INDEXING=false`. The wire test (`tests/http/
 * searchEngineIndexing.http.spec.ts`) proves the three signals on a running build.
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import robots from '../../src/app/robots'
import {
  installNoindexHeader,
  isSearchEngineIndexingAllowed,
  robotsMetadata,
} from '../../src/lib/searchEngineIndexing'

const ORIGINAL = process.env.SEARCH_ENGINE_INDEXING

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.SEARCH_ENGINE_INDEXING
  else process.env.SEARCH_ENGINE_INDEXING = ORIGINAL
})

const OFF_VALUES = ['0', 'false', 'true', 'yes', 'on', 'TRUE', ' 1', '1 ', '01', '']

describe('isSearchEngineIndexingAllowed', () => {
  it('allows indexing on exactly "1"', () => {
    process.env.SEARCH_ENGINE_INDEXING = '1'
    expect(isSearchEngineIndexingAllowed()).toBe(true)
  })

  it('is off when unset', () => {
    delete process.env.SEARCH_ENGINE_INDEXING
    expect(isSearchEngineIndexingAllowed()).toBe(false)
  })

  it.each(OFF_VALUES)('is off for %j', (value) => {
    process.env.SEARCH_ENGINE_INDEXING = value
    expect(isSearchEngineIndexingAllowed()).toBe(false)
  })

  it('does not follow PUBLIC_LIBRARY_ENABLED', () => {
    const library = process.env.PUBLIC_LIBRARY_ENABLED
    try {
      process.env.PUBLIC_LIBRARY_ENABLED = '1'
      delete process.env.SEARCH_ENGINE_INDEXING
      expect(isSearchEngineIndexingAllowed()).toBe(false)
    } finally {
      if (library === undefined) delete process.env.PUBLIC_LIBRARY_ENABLED
      else process.env.PUBLIC_LIBRARY_ENABLED = library
    }
  })
})

describe('robots meta tag and robots.txt', () => {
  it.each([undefined, ...OFF_VALUES])(
    'say noindex and Disallow when the setting is %j',
    (value) => {
      if (value === undefined) delete process.env.SEARCH_ENGINE_INDEXING
      else process.env.SEARCH_ENGINE_INDEXING = value
      expect(robotsMetadata()).toEqual({ robots: 'noindex, nofollow' })
      expect(robots()).toEqual({ rules: { userAgent: '*', disallow: '/' } })
    },
  )

  it('drop the tag and Allow everything when the setting is 1', () => {
    process.env.SEARCH_ENGINE_INDEXING = '1'
    expect(robotsMetadata()).toEqual({ robots: null })
    expect(robots()).toEqual({ rules: { userAgent: '*', allow: '/' } })
  })
})

describe('installNoindexHeader', () => {
  // One test, in order: the hook is process-wide and installs at most once.
  it('adds the header to every response only when indexing is off, including held requests', async () => {
    // Like Next at startup: requests are accepted at once but answered only when the app is ready.
    let ready!: () => void
    const appReady = new Promise<void>((resolve) => (ready = resolve))
    const server = createServer(async (req, res) => {
      if (req.url === '/held') await appReady
      if (req.url === '/explicit') res.writeHead(201, { 'Content-Type': 'text/plain' })
      res.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const get = async (path: string) =>
      (await fetch(`http://127.0.0.1:${port}${path}`)).headers.get('x-robots-tag')
    try {
      process.env.SEARCH_ENGINE_INDEXING = '1'
      installNoindexHeader()
      expect(await get('/implicit')).toBeNull()

      // This request starts before the hook is installed, as during Next's startup.
      const held = get('/held')
      await new Promise((resolve) => setTimeout(resolve, 50))
      delete process.env.SEARCH_ENGINE_INDEXING
      installNoindexHeader()
      installNoindexHeader()
      ready()
      expect(await held).toBe('noindex, nofollow')
      expect(await get('/implicit')).toBe('noindex, nofollow')
      expect(await get('/explicit')).toBe('noindex, nofollow')
    } finally {
      server.close()
    }
  })
})
