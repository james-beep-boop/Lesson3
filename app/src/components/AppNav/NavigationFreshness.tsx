'use client'

/**
 * Keeps the frontend honest across client-side navigations, cheaply (review of #380, 2026-10-11).
 *
 * Next keeps the LAYOUT when the URL changes client-side, and on Back/Forward it restores the PAGE too,
 * from its client cache. So the header's Discuss item, and a cached page's forum controls ("Discuss this
 * version", a redacted post's old text), could outlive a switch-off or a redaction. The first fix
 * refreshed the whole route after every soft URL change: correct, but one extra server render per click.
 *
 *   - **Back/Forward (history traversal)** restores a cached page, which may be out of date in ways no summary
 *     can see: a redaction, new replies. So it always refreshes, as before.
 *   - **An ordinary navigation** renders a dynamic page fresh from the server; only the retained layout
 *     can be stale. So it asks `GET /api/discussion-topics/nav-state` for what the nav shows, and
 *     refreshes only when that differs from what the layout was rendered with.
 *   - ⚑ **Unknown counts as changed** (GPT review 2026-10-11): a failed check, an unreadable answer, or
 *     one that takes longer than `timeoutMs` (the request AND reading its body) refreshes, so a
 *     switch-off is never missed to save a request. A check cancelled by a newer navigation does
 *     nothing; that navigation runs its own.
 *
 *   - **Opening or closing a box on Manage** only rewrites the query (`useOpenPanels`), and must stay
 *     free of requests (D7a). So a query change within `/manage` asks nothing; Back/Forward still
 *     refreshes.
 *
 * A successful mark-read also updates the dot and the number in place, so the thread stays on the page
 * just read. Saving a note for later does the same.
 */
import { useEffect, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'

import { plural } from '@/lib/plural'

export interface NavState {
  forumEnabled: boolean
  unread: boolean
  /** The signed-in person's own notes for later, neither posted nor deleted. */
  waitingNotes: number
}

/** How long a check may take before it is treated as unknown — and so as changed. */
const NAV_CHECK_TIMEOUT_MS = 5_000

const TIMED_OUT = Symbol('timed out')
// The old word is kept on purpose: a page left open from before an update still listens for it.
export const DISCUSSION_READ_EVENT = 'maandalio:discussion-read'

async function readNavState(signal: AbortSignal): Promise<Partial<NavState> | null> {
  const res = await fetch('/api/discussion-topics/nav-state', {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  return res.ok ? res.json() : null
}

/** Beside Discuss: the dot for unread discussions, and the number of notes waiting. */
export function DiscussBadges({ unread, waitingNotes }: Omit<NavState, 'forumEnabled'>) {
  return (
    <>
      {unread && (
        <>
          <span className="app-nav__dot" aria-hidden="true" />
          <span className="visually-hidden"> (unread discussions)</span>
        </>
      )}
      {waitingNotes > 0 && (
        <>
          <span className="app-nav__badge" aria-hidden="true">
            {waitingNotes}
          </span>
          <span className="visually-hidden"> ({plural(waitingNotes, 'note')} to review)</span>
        </>
      )}
    </>
  )
}

/**
 * What the badges show now: what the server rendered, until a discussion is read or a note is saved on
 * this page. Then it asks again and updates in place.
 */
function useNavState(rendered: NavState): NavState {
  const [afterRead, setAfterRead] = useState<{ rendered: NavState; now: NavState }>()
  useEffect(() => {
    let controller: AbortController | undefined
    const updateBadge = () => {
      controller?.abort()
      const request = new AbortController()
      controller = request
      void readNavState(request.signal)
        .then((now) => {
          if (
            !request.signal.aborted &&
            now?.forumEnabled === rendered.forumEnabled &&
            typeof now.unread === 'boolean' &&
            typeof now.waitingNotes === 'number'
          ) {
            const { unread, waitingNotes } = now
            setAfterRead({ rendered, now: { ...rendered, unread, waitingNotes } })
          }
        })
        .catch(() => {})
    }
    window.addEventListener(DISCUSSION_READ_EVENT, updateBadge)
    return () => {
      window.removeEventListener(DISCUSSION_READ_EVENT, updateBadge)
      controller?.abort()
    }
  }, [rendered])
  return afterRead?.rendered === rendered ? afterRead.now : rendered
}

/**
 * The badges in the admin header, where a note is saved from the presentation editor. Only the badges
 * update: a route refresh there could disturb the open editor.
 */
export function LiveDiscussBadges({ rendered }: { rendered: NavState }) {
  return <DiscussBadges {...useNavState(rendered)} />
}

export default function NavigationFreshness({
  rendered,
  timeoutMs = NAV_CHECK_TIMEOUT_MS,
}: {
  rendered: NavState
  timeoutMs?: number
}) {
  const router = useRouter()
  const pathname = usePathname()
  const route = `${pathname}?${useSearchParams().toString()}`
  const previous = useRef({ route, pathname })
  // What the badges show now. A refresh re-renders the layout and updates it, as does an update in place.
  const now = useNavState(rendered)
  const shown = useRef(now)
  useEffect(() => {
    shown.current = now
  }, [now])

  // Set by the browser's history traversal, read by the route change it causes.
  // ⚑ HEARD BEFORE THE RENDER, NOT ON `popstate` (e2e, 2026-10-11). Observed in Chromium with Next 16:
  // Back fires the Navigation API's `navigate` (traverse), then React renders the restored route and
  // runs this component's route effect, and only THEN dispatches `popstate` — so a `popstate` listener,
  // even a capturing one registered first, set the flag too late. The effect saw no traversal, ran only
  // the nav check (which a redaction does not change), and Back showed the redacted text. `navigate`
  // precedes all of it. Only a browser without the API listens to `popstate`, capturing: with both, the
  // late `popstate` set the flag again, and the next box opened on Manage redrew the whole page.
  const traversed = useRef(false)
  useEffect(() => {
    const onTraverse = () => {
      traversed.current = true
    }
    const onNavigate = (event: Event) => {
      if ((event as Event & { navigationType?: string }).navigationType === 'traverse') onTraverse()
    }
    const navigation = (window as Window & { navigation?: EventTarget }).navigation
    if (navigation) {
      navigation.addEventListener('navigate', onNavigate)
      return () => navigation.removeEventListener('navigate', onNavigate)
    }
    window.addEventListener('popstate', onTraverse, { capture: true })
    return () => window.removeEventListener('popstate', onTraverse, { capture: true })
  }, [])

  useEffect(() => {
    const from = previous.current
    if (from.route === route) return
    previous.current = { route, pathname }
    if (traversed.current) {
      traversed.current = false
      router.refresh()
      return
    }
    if (pathname === '/manage' && from.pathname === pathname) return

    let cancelled = false
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs)
    })
    const check = (async (): Promise<boolean> => {
      const now = await readNavState(controller.signal)
      return (
        now == null ||
        now.forumEnabled !== shown.current.forumEnabled ||
        now.unread !== shown.current.unread ||
        now.waitingNotes !== shown.current.waitingNotes
      )
    })()
    // If the deadline wins, the abandoned check rejects later (its request is aborted): handled here.
    check.catch(() => undefined)
    // The race covers the request AND the body read: a stalled body never reaches a resolution.
    Promise.race([check, deadline])
      .then((changed) => {
        if (!cancelled && changed !== false) router.refresh()
      })
      .catch(() => {
        if (!cancelled) router.refresh()
      })
      .finally(() => {
        clearTimeout(timer)
        controller.abort()
      })
    return () => {
      cancelled = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [route, pathname, router, timeoutMs])

  return <DiscussBadges {...now} />
}
