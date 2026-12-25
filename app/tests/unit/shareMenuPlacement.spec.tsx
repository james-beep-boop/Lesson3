// @vitest-environment jsdom
/**
 * Where the lesson page's Share ▾ panel opens (2026-11-10; both edges checked since issue 621). Share
 * is the last button on a row that sits at the right, so the panel hangs from the button's right edge
 * and opens leftwards. If Share wraps to the start of a line, it hangs from the button's left edge.
 * If neither fits, it is kept inside the gutters. The usable width is `clientWidth`, which leaves out
 * a classic scrollbar (`100vw` does not). jsdom has no layout, so the geometry is stubbed.
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

import ShareMenu from '@/app/(frontend)/lessons/[id]/ShareMenu'

const GUTTER = 16
const PANEL = 312 // the CSS width, 19.5rem

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/**
 * A page `viewport` px wide (usable width, scrollbar excluded) with Share spanning `left`..`right`.
 * The wrap is the only element whose rectangle the menu reads; the panel reports its CSS width.
 */
function layout({ viewport, left, right }: { viewport: number; left: number; right: number }) {
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(viewport)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(PANEL)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left,
    right,
    top: 0,
    bottom: 44,
    width: right - left,
    height: 44,
    x: left,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect)
  document.documentElement.style.setProperty('--app-content-pad-sm', `${GUTTER}px`)
}

const toggle = () => fireEvent.click(screen.getByRole('button', { name: 'Share ▾' }))
const panel = () => document.querySelector('.share-menu') as HTMLElement

/** The panel's left and right edges in viewport coordinates, from the wrap's left and the style. */
function edges(wrapLeft: number) {
  const left = wrapLeft + parseFloat(panel().style.left)
  const width = Math.min(PANEL, parseFloat(panel().style.maxWidth))
  return { left, right: left + width }
}

describe('ShareMenu — panel placement', () => {
  it('hangs from the right edge of Share when it fits (desktop and phone)', () => {
    for (const { viewport, left, right } of [
      { viewport: 1280, left: 1180, right: 1264 },
      { viewport: 844, left: 760, right: 820 },
      { viewport: 390, left: 290, right: 374 },
    ]) {
      layout({ viewport, left, right })
      render(<ShareMenu subStrandName="Cells and Tissues" planId={1} versionId={2} />)
      toggle()
      expect(edges(left).right, `at ${viewport}px`).toBe(right)
      expect(panel().style.right).toBe('auto')
      cleanup()
      vi.restoreAllMocks()
    }
  })

  it('clamps to the usable width, so a classic scrollbar does not push it off the left (review)', () => {
    // 320px window, 17px scrollbar: usable 303px, Share ends at 303 - 16 = 287. With `100vw` the panel
    // was 288px and started at x=-1, which flipped it off the right edge.
    layout({ viewport: 303, left: 203, right: 287 })
    render(<ShareMenu subStrandName="Cells and Tissues" planId={1} versionId={2} />)
    toggle()
    expect(panel().style.maxWidth).toBe(`${303 - 2 * GUTTER}px`)
    expect(edges(203)).toEqual({ left: GUTTER, right: 287 })
  })

  it('hangs from the left edge of Share when Share wraps to the start of a line', () => {
    for (const viewport of [320, 390, 844]) {
      layout({ viewport, left: GUTTER, right: GUTTER + 84 })
      render(<ShareMenu subStrandName="Cells and Tissues" planId={1} versionId={2} />)
      toggle()
      const e = edges(GUTTER)
      expect(e.left, `at ${viewport}px`).toBe(GUTTER)
      expect(e.right, `at ${viewport}px`).toBeLessThanOrEqual(viewport - GUTTER)
      cleanup()
      vi.restoreAllMocks()
    }
  })

  it('stays inside both gutters when neither edge of Share fits', () => {
    for (const [left, right] of [
      [120, 200],
      [150, 230],
      [60, 140],
    ]) {
      layout({ viewport: 390, left, right })
      render(<ShareMenu subStrandName="Cells and Tissues" planId={1} versionId={2} />)
      toggle()
      const e = edges(left)
      expect(e.left, `Share at ${left}`).toBeGreaterThanOrEqual(GUTTER)
      expect(e.right, `Share at ${left}`).toBeLessThanOrEqual(390 - GUTTER)
      cleanup()
      vi.restoreAllMocks()
    }
  })

  it('re-places the open panel when the viewport changes, without reopening (review)', () => {
    // Each case: open at one size, then turn the phone (or resize the window) with Share still open.
    for (const [from, to] of [
      // Landscape → 320px portrait, Share ending at 304: the landscape limit allowed 312px, so the
      // panel started at x=-8.
      [
        { viewport: 844, left: 740, right: 820 },
        { viewport: 320, left: 220, right: 304 },
      ],
      // Portrait → landscape: the panel widens to 312px and stays on Share's right edge.
      [
        { viewport: 320, left: 220, right: 304 },
        { viewport: 844, left: 740, right: 820 },
      ],
      // Desktop → narrow, Share wrapped to the start of a line: hangs from its left edge.
      [
        { viewport: 1280, left: 1180, right: 1264 },
        { viewport: 390, left: GUTTER, right: GUTTER + 84 },
      ],
    ]) {
      layout(from)
      render(<ShareMenu subStrandName="Cells and Tissues" planId={1} versionId={2} />)
      toggle()
      vi.restoreAllMocks()
      layout(to)
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
      const e = edges(to.left)
      const at = `${from.viewport}px → ${to.viewport}px`
      expect(panel().style.maxWidth, at).toBe(`${to.viewport - 2 * GUTTER}px`)
      expect(e.left, at).toBeGreaterThanOrEqual(GUTTER)
      expect(e.right, at).toBeLessThanOrEqual(to.viewport - GUTTER)
      const width = Math.min(PANEL, to.viewport - 2 * GUTTER)
      if (to.right - width >= 0) expect(e.right, at).toBe(to.right)
      else expect(e.left, at).toBe(to.left)
      cleanup()
      vi.restoreAllMocks()
    }
  })

  it('stops listening for resizes once closed', () => {
    const remove = vi.spyOn(window, 'removeEventListener')
    layout({ viewport: 390, left: 290, right: 374 })
    render(<ShareMenu subStrandName="Cells and Tissues" planId={1} versionId={2} />)
    toggle()
    toggle()
    expect(remove).toHaveBeenCalledWith('resize', expect.any(Function))
  })

  it('measures afresh on every opening', () => {
    layout({ viewport: 390, left: GUTTER, right: GUTTER + 84 })
    render(<ShareMenu subStrandName="Cells and Tissues" planId={1} versionId={2} />)
    toggle()
    expect(edges(GUTTER).left).toBe(GUTTER)
    toggle()
    expect(panel()).toBeNull()
    vi.restoreAllMocks()
    layout({ viewport: 390, left: 290, right: 374 })
    toggle()
    expect(edges(290).right).toBe(374)
  })
})
