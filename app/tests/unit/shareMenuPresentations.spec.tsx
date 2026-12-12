// @vitest-environment jsdom
/**
 * The lesson page's Share ▾ offers every presentation at once (issue 653): two rows directly under
 * Download as JSON, or under Download all — PDF when JSON is hidden, only when the page shows a
 * presentation (the page passes `hasPresentations`, from the decks it shows). A click shows the
 * same "Preparing…" status as the other download-all rows.
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

import ShareMenu from '@/app/(frontend)/lessons/[id]/ShareMenu'
import type { InterfaceMode } from '@/lib/advancedTools'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const PDF_ROW = 'Download all presentations — PDF (.zip)'
const PPTX_ROW = 'Download all presentations — PowerPoint (.zip)'

function open(hasPresentations: boolean, mode: InterfaceMode = 'standard') {
  render(
    <ShareMenu
      subStrandName="Cells and Tissues"
      planId={1}
      versionId={2}
      semver="1.0.0"
      mode={mode}
      hasPresentations={hasPresentations}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Share ▾' }))
}

/** The panel's direct rows, by their text. */
const rows = () =>
  [...document.querySelectorAll('.share-menu > button')].map((row) => row.textContent)

describe('ShareMenu — all presentations', () => {
  it('has no presentation rows when the page shows no presentation', () => {
    open(false)
    expect(screen.queryByRole('button', { name: PDF_ROW })).toBeNull()
    expect(screen.queryByRole('button', { name: PPTX_ROW })).toBeNull()
  })

  it('puts the two rows under Download all — PDF in Standard, under Download as JSON in Advanced', () => {
    open(true)
    expect(rows()).toEqual([
      'Download all — Word (.zip)',
      'Download all — PDF (.zip)',
      PDF_ROW,
      PPTX_ROW,
    ])
    cleanup()
    open(true, 'advanced')
    expect(rows().slice(0, 5)).toEqual([
      'Download all — Word (.zip)',
      'Download all — PDF (.zip)',
      'Download as JSON',
      PDF_ROW,
      PPTX_ROW,
    ])
  })

  it.each([
    [PDF_ROW, 'pdf'],
    [PPTX_ROW, 'pptx'],
  ])('%s asks for this version’s ZIP and shows Preparing… meanwhile', async (row, as) => {
    let finish: (response: Response) => void = () => {}
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (finish = resolve)))
    vi.stubGlobal('fetch', fetchMock)
    open(true)
    fireEvent.click(screen.getByRole('button', { name: row }))
    // The first request prepares the ZIP with a POST (the step that renders).
    expect(fetchMock).toHaveBeenCalledWith(`/api/lesson-plan-presentations/2?as=${as}`, {
      method: 'POST',
      credentials: 'same-origin',
    })
    expect((await screen.findByRole('status')).textContent).toBe('Preparing…')
    // The rows are disabled while one download runs, like the other download-all rows.
    fireEvent.click(screen.getByRole('button', { name: 'Share ▾' }))
    expect(screen.getByRole('button', { name: PDF_ROW }).hasAttribute('disabled')).toBe(true)
    finish(new Response('{"errors":[{"message":"Downloads are busy."}]}', { status: 503 }))
    expect((await screen.findByRole('alert')).textContent).toBe('Downloads are busy.')
  })
})
