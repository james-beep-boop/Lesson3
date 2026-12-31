'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * Opening and closing for the top navigation's two dropdowns, the Guide menu and the account menu. Put
 * `wrapRef` on the element holding the button and the dropdown, and `triggerRef` on the button.
 *
 * Disclosure pattern, NOT ARIA menu roles (D6): role="menu"/aria-haspopup promise arrow-key navigation
 * these never implemented. For a few items, plain tab order through a toggled region is the honest
 * semantics (APG disclosure-navigation pattern). Escape, a click outside and moving focus outside close
 * it, so the two are never open together and Escape returns focus to the right button.
 */
export function useHeaderMenu() {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onOutside = (e: Event) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        // Escape is a keyboard dismissal — return focus to the trigger so the user isn't dropped
        // at the top of the document (APG disclosure pattern). Outside-CLICK deliberately doesn't.
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('focusin', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('focusin', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return { open, setOpen, wrapRef, triggerRef }
}
