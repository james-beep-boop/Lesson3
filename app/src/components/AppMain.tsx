'use client'

import React, { useEffect, useRef, useState } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'

import PagePlaceholder from '@/components/PagePlaceholder'

/** A page that arrives sooner than this never shows the placeholder, so fast pages do not flash. */
export const PLACEHOLDER_DELAY_MS = 300

/** The pages whose loading shows the placeholder: the catalogue, a lesson and a comparison. */
const PLACEHOLDER_PATH = /^\/((lessons\/[^/]+(\/compare)?|decks\/[^/]+\/compare)\/?)?$/

/**
 * The App's `<main>`. After a click on a link to the catalogue, a lesson or a comparison, it swaps the
 * old page for the grey placeholder (`PagePlaceholder`) until the new page arrives (issue 631).
 *
 * ⚑ WHY NOT `loading.tsx`. A loading boundary makes Next send the page with status 200 before the page
 * has decided anything, so a deleted lesson's `notFound()` became a 200 and a signed-out redirect
 * became a 200 page. Checking first, outside the boundary, kept the status but then held the
 * placeholder back until that check finished. Watching the click in the browser keeps every status
 * real and shows the placeholder without waiting for the server. A first page load shows the
 * browser's own loading indicator instead.
 *
 * The old page stays mounted, only hidden, so nothing on it is lost if the reader comes back.
 */
export default function AppMain({ children }: { children: React.ReactNode }) {
  const location = `${usePathname()}?${useSearchParams()}`
  // The page the reader was on when the placeholder went up. It shows only while they are still
  // there, so a timer that fires just as the new page arrives cannot leave it up.
  const [pendingFrom, setPendingFrom] = useState<string | null>(null)
  const pending = pendingFrom === location
  // A new page arrived: drop the placeholder (React's "adjust state when a value changes" pattern).
  const [arrived, setArrived] = useState(location)
  if (arrived !== location) {
    setArrived(location)
    setPendingFrom(null)
  }
  const shownLocation = useRef(location)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    shownLocation.current = location
    window.clearTimeout(timer.current)
  }, [location])

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return
      }
      const link = (event.target as Element | null)?.closest?.('a[href]')
      if (!(link instanceof HTMLAnchorElement)) return
      if ((link.target && link.target !== '_self') || link.hasAttribute('download')) return
      const to = new URL(link.href, window.location.href)
      const here = window.location
      if (to.origin !== here.origin || !PLACEHOLDER_PATH.test(to.pathname)) return
      if (to.pathname === here.pathname && to.search === here.search) return
      const from = shownLocation.current
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setPendingFrom(from), PLACEHOLDER_DELAY_MS)
    }
    // Coming Back to this page from the browser's page cache restores it as it was left, placeholder
    // included, so clear it.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        window.clearTimeout(timer.current)
        setPendingFrom(null)
      }
    }
    document.addEventListener('click', onClick)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      document.removeEventListener('click', onClick)
      window.removeEventListener('pageshow', onPageShow)
      window.clearTimeout(timer.current)
    }
  }, [])

  return (
    <>
      <main className="app-main" hidden={pending}>
        {children}
      </main>
      {pending && (
        <main className="app-main">
          <PagePlaceholder />
        </main>
      )}
    </>
  )
}
