// @vitest-environment jsdom
/**
 * Make Official is one piece for plans and presentations (issue 740): the version series decides
 * which endpoint it calls, and the delete-previous consent names the Official it was given.
 */
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { makeOfficialUrl, useMakeOfficial } from '../../src/components/useMakeOfficial'
import { deckSeries, planSeries, type VersionSeries } from '../../src/lib/versionSeries'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('makeOfficialUrl', () => {
  it('builds the presentation and lesson plan endpoints from the series', () => {
    expect(makeOfficialUrl(deckSeries, 12, false, 3)).toBe(
      '/api/deck-versions/12/make-official?deletePrevious=false',
    )
    expect(makeOfficialUrl(planSeries, 12, false, 3)).toBe(
      '/api/lesson-bundle-versions/12/make-official?deletePrevious=false',
    )
  })

  it('names the previous Official only when deleting it', () => {
    expect(makeOfficialUrl(deckSeries, 12, true, 3)).toBe(
      '/api/deck-versions/12/make-official?deletePrevious=true&expectedPreviousOfficialId=3',
    )
    expect(makeOfficialUrl(planSeries, 12, true, null)).toBe(
      '/api/lesson-bundle-versions/12/make-official?deletePrevious=true&expectedPreviousOfficialId=',
    )
  })
})

describe('useMakeOfficial', () => {
  const cases: [VersionSeries, string][] = [
    [deckSeries, 'deck-versions'],
    [planSeries, 'lesson-bundle-versions'],
  ]

  it.each(cases)('posts to the %s series endpoint and then refreshes', async (series, path) => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith('/recovery/unsaved-count')
        ? Response.json({ otherUsers: 0, includesCaller: false })
        : Response.json({ ok: true }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const onDone = vi.fn()
    const { result } = renderHook(() =>
      useMakeOfficial({ series, versionId: 12, officialVersionId: 3, onDone }),
    )

    await act(() => result.current.makeOfficial())

    expect(confirm.mock.calls[0]![0]).toContain('Also delete the previously-Official version?')
    // The unsaved-work lookup asks about the previous Official in the same series.
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/${path}/3/recovery/unsaved-count`,
      expect.anything(),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/${path}/12/make-official?deletePrevious=true&expectedPreviousOfficialId=3`,
      { method: 'POST', credentials: 'same-origin' },
    )
    expect(onDone).toHaveBeenCalledOnce()
    expect(result.current.error).toBeNull()
    expect(result.current.busy).toBe(false)
  })

  it('shows the failure and does not refresh when the server refuses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 400 })),
    )
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const onDone = vi.fn()
    const { result } = renderHook(() =>
      useMakeOfficial({ series: deckSeries, versionId: 12, officialVersionId: null, onDone }),
    )

    await act(() => result.current.makeOfficial())

    expect(onDone).not.toHaveBeenCalled()
    expect(result.current.error).toBe("Couldn't mark this version Official. Please try again.")
    expect(result.current.busy).toBe(false)
  })
})
