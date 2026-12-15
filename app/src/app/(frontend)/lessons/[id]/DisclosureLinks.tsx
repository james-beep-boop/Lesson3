'use client'

import { useEffect } from 'react'

/**
 * The lesson page's collapsed blocks are native `<details>`; this is the only script they need
 * (interface refinement 2026-11-10, step 5).
 *
 * 1. A link to a block opens it: an inbound `#lesson-7` on load, a hash change, and a click on any
 *    in-page link (the sticky jump nav), including one to the hash already in the address bar, which
 *    fires no hashchange. The block is opened FIRST and then scrolled to, so it lands below the
 *    sticky toolbar (`scroll-margin-top` on `.doc-disclosure`) instead of as a closed heading.
 *    The offset is the toolbar's MEASURED height (`--lesson-toolbar-h`), because the toolbar wraps
 *    to one or two rows depending on the reader's role and the screen width.
 * 2. Opening a lesson by its title records `#lesson-n` with `replaceState`: no scroll jump and no new
 *    history entry. `EditActions` reads that hash, so Edit still lands on the lesson being read,
 *    which only the jump nav used to set.
 * 3. A presentation link whose menu cannot open (`arrivalNoticeId`, issue 654 review R8) lands on the
 *    notice that says so, not on the lesson its `#lesson-n` names: that row would scroll the notice,
 *    and its recovery link, out of view. The lesson is still opened. Rendered also when the preview
 *    failed, where the fallback presentation list carries the `lesson-n` anchors.
 * 4. Opening a lesson is counted (usage counts, issue 877): one beacon per lesson per page view to
 *    `lesson-opened`, with no body and no answer read. A lost beacon loses only a count.
 */
export default function DisclosureLinks({
  arrivalNoticeId = null,
  presentationLesson = null,
  versionId = null,
}: {
  /** The id of a notice to land on instead of the link's lesson. */
  arrivalNoticeId?: string | null
  /** The presentation's position in the displayed version. An older link may carry its old number. */
  presentationLesson?: number | null
  /** The lesson plan version shown, whose opened lessons are counted. */
  versionId?: number | null
} = {}) {
  useEffect(() => {
    const openTarget = (hash: string, scroll: boolean) => {
      let id: string
      try {
        id = decodeURIComponent(hash.replace(/^#/, ''))
      } catch {
        return // a malformed fragment such as `#%` names no block; the lesson stays readable
      }
      if (!id) return
      const el = document.getElementById(id)
      if (!(el instanceof HTMLDetailsElement) || !el.classList.contains('doc-disclosure')) return
      el.open = true
      if (scroll) el.scrollIntoView({ block: 'start' })
    }

    // The sticky toolbar's real height, for `.doc-disclosure`'s scroll-margin: it wraps to a
    // different number of rows by role and width, so no fixed offset clears it everywhere.
    const toolbar = document.querySelector<HTMLElement>('.lesson-toolbar')
    const root = document.documentElement
    let observer: ResizeObserver | null = null
    if (toolbar) {
      const measure = () =>
        root.style.setProperty('--lesson-toolbar-h', `${toolbar.offsetHeight}px`)
      measure()
      if ('ResizeObserver' in window) {
        observer = new ResizeObserver(measure)
        observer.observe(toolbar)
      }
    }

    const notice = arrivalNoticeId ? document.getElementById(arrivalNoticeId) : null
    openTarget(
      presentationLesson == null ? window.location.hash : `#lesson-${presentationLesson}`,
      !notice,
    )
    // After the browser's own jump to the fragment, which it makes before this runs.
    notice?.scrollIntoView({ block: 'start' })

    const onHashChange = () => openTarget(window.location.hash, true)
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href^="#"]')
      if (a) openTarget(a.getAttribute('href') ?? '', false) // the browser's own jump follows
    }
    const counted = new Set<string>()
    const onToggle = (e: Event) => {
      const el = e.target
      if (!(el instanceof HTMLDetailsElement) || !el.open) return
      const n = el.dataset.lesson
      if (n && versionId != null && !counted.has(n)) {
        counted.add(n)
        navigator.sendBeacon?.(
          `/api/lesson-bundle-versions/${versionId}/lesson-opened?lesson=${encodeURIComponent(n)}`,
        )
      }
      if (n && window.location.hash !== `#lesson-${n}`)
        window.history.replaceState(
          window.history.state,
          '',
          `${window.location.pathname}${window.location.search}#lesson-${n}`,
        )
    }

    window.addEventListener('hashchange', onHashChange)
    document.addEventListener('click', onClick)
    // `toggle` does not bubble; a capturing listener still sees it on every block.
    document.addEventListener('toggle', onToggle, true)
    return () => {
      window.removeEventListener('hashchange', onHashChange)
      document.removeEventListener('click', onClick)
      document.removeEventListener('toggle', onToggle, true)
      observer?.disconnect()
      root.style.removeProperty('--lesson-toolbar-h')
    }
  }, [arrivalNoticeId, presentationLesson, versionId])
  return null
}
