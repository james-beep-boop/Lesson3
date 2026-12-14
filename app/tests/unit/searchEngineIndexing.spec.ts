/**
 * Search engine indexing switch (`src/lib/searchEngineIndexing.ts`, `src/app/robots.ts`; issue 873).
 *
 * Only the exact string `'1'` lets search engines list the site. `0`, `false`, `no` and the like are
 * truthy strings in JS, so a loose check would invite Google onto a school's sign-in page because
 * someone wrote `SEARCH_ENGINE_INDEXING=false`. The wire test (`tests/http/
 * searchEngineIndexing.http.spec.ts`) proves the three signals on a running build.
 */
import { channel } from 'node:diagnostics_channel'
import type { ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'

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
  const publish = () => {
    const setHeader = vi.fn()
    channel('http.server.request.start').publish({
      response: { setHeader } as unknown as ServerResponse,
    })
    return setHeader
  }

  // One test, in order: the subscription is process-wide and installs at most once.
  it('adds the header to every response only when indexing is off, and installs once', () => {
    process.env.SEARCH_ENGINE_INDEXING = '1'
    installNoindexHeader()
    expect(publish()).not.toHaveBeenCalled()

    delete process.env.SEARCH_ENGINE_INDEXING
    installNoindexHeader()
    installNoindexHeader()
    const setHeader = publish()
    expect(setHeader).toHaveBeenCalledTimes(1)
    expect(setHeader).toHaveBeenCalledWith('X-Robots-Tag', 'noindex, nofollow')
  })
})
