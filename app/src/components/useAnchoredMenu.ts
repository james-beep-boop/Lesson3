'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/**
 * The open/close and placement behaviour of the lesson page's `.share-wrap` / `.share-menu` panels:
 * the Share menu and each lesson's Presentation menu (issue 652). One copy, so the two menus cannot
 * drift apart. Put `wrapRef` on the `.share-wrap`, `triggerRef` on its button and `panelRef` on the
 * `.share-menu`.
 *
 * APG disclosure pattern (the app standard since D6): an aria-expanded button + a toggled panel in
 * plain tab order — not menu ARIA. Outside-click and Escape close it.
 */
export function useAnchoredMenu(initiallyOpen = false) {
  // Open on arrival when a link asked for this menu (a presentation reference, issue 654).
  const [open, setOpen] = useState(initiallyOpen)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  // ⚑ WHICH EDGE THE PANEL HANGS FROM. Share ▾ is the last button on the action row, which sits at
  // the right (interface refinement 2026-11-10), so the panel opens leftwards from the button's
  // right edge (`.share-menu` is `right: 0`). If the row wraps and Share lands at the START of a
  // line, that would run off the other side, so the panel is measured before paint and hung from
  // the button's left edge instead. If neither edge fits, it is kept inside the gutters.
  // ⚑ MEASURED AGAINST `clientWidth`, NOT `100vw` (issue 621 review): `100vw` includes a classic
  // scrollbar, so a 288px panel at 320px started at x=-1 and the old "flip when left < 0" rule then
  // ran it far off the right. Both edges are checked, and the width is clamped to the usable width
  // minus the phone gutters.
  // ⚑ RE-PLACED ON EVERY RESIZE, not only on opening (issue 621 review): turning a phone with Share
  // open changes the usable width, and the landscape limits would run the panel off a 320px screen.
  // The styles are written to the element directly, because each pass first clears them to read the
  // panel's CSS width; a React `style` prop would skip re-applying a value it thinks is unchanged.
  const panelRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = panelRef.current
    const wrap = wrapRef.current
    if (!open || !panel || !wrap) return
    const place = () => {
      panel.style.left = panel.style.right = panel.style.maxWidth = ''
      const viewport = document.documentElement.clientWidth
      const gutter =
        parseFloat(getComputedStyle(panel).getPropertyValue('--app-content-pad-sm')) || 16
      const maxWidth = viewport - 2 * gutter
      const width = Math.min(panel.offsetWidth, maxWidth)
      const { left, right } = wrap.getBoundingClientRect()
      let start = right - width // hang from the button's right edge
      if (start < 0) start = left // …or from its left edge
      if (start + width > viewport) start = Math.max(gutter, viewport - gutter - width) // …or fit
      panel.style.left = `${start - left}px`
      panel.style.right = 'auto'
      panel.style.maxWidth = `${maxWidth}px`
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open])
  // Outside click / Escape close the panel (same behaviour as the user menu's disclosure). Escape
  // from inside the panel puts focus back on its button: the focused item is about to disappear, and
  // focus would otherwise fall to the page, losing a keyboard user's place. Focus moving to anything
  // outside the button and panel (Tab past the last item, Shift+Tab before the button) closes it too:
  // an open panel left behind would cover the next lesson row's Presentation button while it has
  // focus. A click on the panel's own text moves focus to nothing, so it keeps the panel open.
  // ⚑ A DIALOG OVER THE PAGE IS NOT "OUTSIDE" (issue 654 review). A link can open this menu on
  // arrival, and on a first sign-in the Welcome tour opens over it at the same moment: the tour takes
  // focus, and its × or backdrop is clicked to close it. Neither is the reader leaving the menu, which
  // must still be open when the tour is gone. Every app dialog is a `Modal` (`.modal-backdrop`).
  useEffect(() => {
    if (!open) return
    const inDialog = (e: Event) =>
      e.target instanceof Element && !!e.target.closest('.modal-backdrop')
    const isOutside = (e: Event) =>
      !!wrapRef.current && !wrapRef.current.contains(e.target as Node) && !inDialog(e)
    const onDocClick = (e: MouseEvent) => {
      if (isOutside(e)) setOpen(false)
    }
    const onFocusIn = (e: FocusEvent) => {
      if (isOutside(e)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || inDialog(e)) return // a dialog's Escape closes the dialog only
      if (panelRef.current?.contains(document.activeElement)) triggerRef.current?.focus()
      setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [open])

  return { open, setOpen, wrapRef, triggerRef, panelRef }
}
