// @vitest-environment jsdom
/**
 * Make Official is one piece for plans and presentations (issue 740): the version series decides
 * which endpoint it calls. It asks one plain question and never deletes anything (issue 1052).
 */
import React from 'react'
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useMakeOfficial } from '../../src/components/useMakeOfficial'
import { deckSeries, planSeries, type VersionSeries } from '../../src/lib/versionSeries'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useMakeOfficial', () => {
  const cases: [string, VersionSeries][] = [
    ['deck-versions', deckSeries],
    ['lesson-bundle-versions', planSeries],
  ]

  it.each(cases)('posts to the %s endpoint and then refreshes', async (path, series) => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const onDone = vi.fn()
    const { result } = renderHook(() => useMakeOfficial({ series, versionId: 12, onDone }))

    await act(() => result.current.makeOfficial())

    expect(confirm).toHaveBeenCalledExactlyOnceWith('Make this the Official version?')
    // One request, with no delete option and no draft-count lookup for a delete.
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`/api/${path}/12/make-official`, {
      method: 'POST',
      credentials: 'same-origin',
    })
    expect(onDone).toHaveBeenCalledOnce()
    expect(result.current.error).toBeNull()
    expect(result.current.busy).toBe(false)
  })

  it.each(cases)('does nothing on Cancel (%s)', async (_, series) => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const onDone = vi.fn()
    const { result } = renderHook(() => useMakeOfficial({ series, versionId: 12, onDone }))

    await act(() => result.current.makeOfficial())

    expect(fetchMock).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
    expect(result.current.busy).toBe(false)
  })

  it.each([
    { role: 'Site administrator', series: planSeries, canApprove: true },
    { role: 'Site administrator', series: deckSeries, canApprove: true },
    { role: 'Subject administrator', series: planSeries, canApprove: false },
    { role: 'Subject administrator', series: deckSeries, canApprove: false },
  ])(
    'lets a $role promote an approved $series.versions version without asking for approval',
    async ({ series, canApprove }) => {
      const fetchMock = vi.fn(async () => Response.json({ ok: true }))
      vi.stubGlobal('fetch', fetchMock)
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
      const onDone = vi.fn()
      const { result } = renderHook(() =>
        useMakeOfficial({
          series,
          versionId: 12,
          canApprove,
          approved: true,
          showClassroomNotice: !canApprove,
          onDone,
        }),
      )

      await act(() => result.current.makeOfficial())

      expect(result.current.confirmation).toBeNull()
      expect(confirm).toHaveBeenCalledExactlyOnceWith('Make this the Official version?')
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        `/api/${series.versions}/12/make-official`,
        { method: 'POST', credentials: 'same-origin' },
      )
      expect(onDone).toHaveBeenCalledWith(true)
    },
  )

  it('shows the failure and does not refresh when the server refuses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 400 })),
    )
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const onDone = vi.fn()
    const { result } = renderHook(() =>
      useMakeOfficial({ series: deckSeries, versionId: 12, onDone }),
    )

    await act(() => result.current.makeOfficial())

    expect(onDone).not.toHaveBeenCalled()
    expect(result.current.error).toBe("Couldn't mark this version Official. Please try again.")
    expect(result.current.busy).toBe(false)
  })
})

it('asks for optional curation approval and sends it in the same request as promotion', async () => {
  const fetchMock = vi.fn(async () => Response.json({ ok: true }))
  vi.stubGlobal('fetch', fetchMock)
  const onDone = vi.fn()
  function Controls() {
    const official = useMakeOfficial({
      series: planSeries,
      versionId: 12,
      canApprove: true,
      onDone,
    })
    return (
      <>
        <button type="button" onClick={official.makeOfficial}>
          Make Official
        </button>
        {official.confirmation}
      </>
    )
  }
  render(<Controls />)
  fireEvent.click(screen.getByRole('button', { name: 'Make Official' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Make this the Official version?' }))
  const box = dialog.getByRole<HTMLInputElement>('checkbox', {
    name: 'Approved by the curation committee',
  })
  expect(box.checked).toBe(false)
  expect(dialog.queryByLabelText('Decision date or number')).toBeNull()
  fireEvent.click(box)
  fireEvent.change(dialog.getByLabelText('Decision date or number'), {
    target: { value: 'Decision 17' },
  })
  await act(async () => {
    fireEvent.click(dialog.getByRole('button', { name: 'Make Official' }))
  })
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    '/api/lesson-bundle-versions/12/make-official',
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedByCuration: true, decision: 'Decision 17' }),
    },
  )
  expect(onDone).toHaveBeenCalledWith(true)
})
