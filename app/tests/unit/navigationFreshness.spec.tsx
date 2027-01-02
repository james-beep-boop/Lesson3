// @vitest-environment jsdom
/**
 * The retained-layout check (`components/AppNav/NavigationFreshness.tsx`; review of #380, 2026-10-11).
 *
 * ⚑ THE LOAD-BEARING CASES: an ordinary soft navigation asks the small nav-state endpoint and does NOT
 * re-render the route; a switch-off or a changed dot DOES; and an unreadable answer refreshes, so a
 * switch-off is never missed to save a request. Nothing happens on arrival or for an unchanged URL.
 */
import React from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({ path: '/lessons/1', query: '', refresh: vi.fn() }))
vi.mock('next/navigation', () => ({
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.query),
  useRouter: () => ({ refresh: nav.refresh }),
}))
import NavigationFreshness, {
  DISCUSSION_READ_EVENT,
  type NavState,
} from '../../src/components/AppNav/NavigationFreshness'
import MarkThreadRead from '../../src/components/Discussions/MarkThreadRead'

const ON: NavState = { forumEnabled: true, unread: false, waitingNotes: 0 }

function answer(body: unknown, status = 200) {
  const fetchMock = vi.fn(
    async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status }),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  nav.path = '/lessons/1'
  nav.query = ''
  nav.refresh.mockClear()
})

describe('navigation freshness', () => {
  it('clears the badge after a thread is marked read and keeps the reader on that page', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      Response.json(url.endsWith('/mark-read') ? { ok: true, lastReadSeq: 2 } : ON),
    )
    vi.stubGlobal('fetch', fetchMock)
    render(
      <>
        <NavigationFreshness rendered={{ ...ON, unread: true }} />
        <MarkThreadRead topicId={7} fromSeq={0} throughSeq={2} />
      </>,
    )
    expect(screen.getByText('(unread discussions)')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('(unread discussions)')).toBeNull())
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/discussion-topics/7/mark-read',
      '/api/discussion-topics/nav-state',
    ])
    expect(nav.refresh).not.toHaveBeenCalled()
  })
  it('shows the notes waiting, beside the dot when both, and nothing at 0', () => {
    const shown = (state: Partial<NavState>) => {
      const { container, unmount } = render(<NavigationFreshness rendered={{ ...ON, ...state }} />)
      const result = {
        text: container.textContent,
        dot: container.querySelector('.app-nav__dot') !== null,
        badge: container.querySelector('.app-nav__badge[aria-hidden="true"]')?.textContent,
      }
      unmount()
      return result
    }
    expect(shown({})).toEqual({ text: '', dot: false, badge: undefined })
    expect(shown({ waitingNotes: 3 })).toEqual({
      text: '3 (3 notes to review)',
      dot: false,
      badge: '3',
    })
    expect(shown({ waitingNotes: 1, unread: true })).toEqual({
      text: ' (unread discussions)1 (1 note to review)',
      dot: true,
      badge: '1',
    })
  })

  it('updates the number in place, and the next navigation compares with it', async () => {
    const fetchMock = answer({ ...ON, waitingNotes: 2 })
    const rendered = { ...ON, waitingNotes: 3 }
    const { rerender } = render(<NavigationFreshness rendered={rendered} />)
    expect(screen.getByText('(3 notes to review)')).toBeTruthy()
    window.dispatchEvent(new Event(DISCUSSION_READ_EVENT))
    await waitFor(() => expect(screen.getByText('(2 notes to review)')).toBeTruthy())
    nav.path = '/'
    rerender(<NavigationFreshness rendered={rendered} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await new Promise((r) => setTimeout(r, 0))
    expect(nav.refresh).not.toHaveBeenCalled()
  })

  it('does nothing on arrival or for an unchanged URL', () => {
    const fetchMock = answer(ON)
    const { rerender } = render(<NavigationFreshness rendered={ON} />)
    rerender(<NavigationFreshness rendered={ON} />)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(nav.refresh).not.toHaveBeenCalled()
  })

  it('checks after a soft navigation, and does not re-render the route when nothing changed', async () => {
    const fetchMock = answer(ON)
    const { rerender } = render(<NavigationFreshness rendered={ON} />)
    nav.path = '/'
    rerender(<NavigationFreshness rendered={ON} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/discussion-topics/nav-state')
    await new Promise((r) => setTimeout(r, 0))
    expect(nav.refresh).not.toHaveBeenCalled()
  })

  // ⚑ Manage mirrors its open boxes into the address (`useOpenPanels`), and D7a promises that opening
  // or closing one costs no request. A failed check here redrew the whole dashboard.
  it('asks nothing when a box opens or closes on Manage, and still checks on arriving there', async () => {
    const fetchMock = answer({}, 500)
    nav.path = '/manage'
    const { rerender } = render(<NavigationFreshness rendered={ON} />)
    for (const query of ['open=users', 'open=users%2Cusers.access', 'open=users&at=sg-1', '']) {
      nav.query = query
      rerender(<NavigationFreshness rendered={ON} />)
    }
    await new Promise((r) => setTimeout(r, 0))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(nav.refresh).not.toHaveBeenCalled()

    nav.path = '/guide'
    rerender(<NavigationFreshness rendered={ON} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    nav.path = '/manage'
    rerender(<NavigationFreshness rendered={ON} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })

  it('refreshes once for Back on Manage, and not again for the next box', async () => {
    const navigation = new EventTarget()
    Object.defineProperty(window, 'navigation', { value: navigation, configurable: true })
    try {
      const fetchMock = answer(ON)
      nav.path = '/manage'
      nav.query = 'open=users%2Cusers.access'
      const { rerender } = render(<NavigationFreshness rendered={ON} />)
      navigation.dispatchEvent(Object.assign(new Event('navigate'), { navigationType: 'traverse' }))
      nav.query = 'open=users'
      rerender(<NavigationFreshness rendered={ON} />)
      // Chromium dispatches `popstate` only after the restored route has rendered.
      window.dispatchEvent(new PopStateEvent('popstate'))
      expect(nav.refresh).toHaveBeenCalledTimes(1)

      nav.query = ''
      rerender(<NavigationFreshness rendered={ON} />)
      await new Promise((r) => setTimeout(r, 0))
      expect(nav.refresh).toHaveBeenCalledTimes(1)
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      delete (window as Window & { navigation?: EventTarget }).navigation
    }
  })

  it('re-renders the route when the forum was switched off, the dot changed, or the number did', async () => {
    for (const now of [
      { ...ON, forumEnabled: false },
      { ...ON, unread: true },
      { ...ON, waitingNotes: 1 },
    ]) {
      nav.refresh.mockClear()
      answer(now)
      const { rerender, unmount } = render(<NavigationFreshness rendered={ON} />)
      nav.query = `page=${Math.random()}`
      rerender(<NavigationFreshness rendered={ON} />)
      await waitFor(() => expect(nav.refresh).toHaveBeenCalledTimes(1))
      unmount()
    }
  })

  it('treats an unreadable answer as a change, so a switch-off is never missed', async () => {
    answer({ errors: [] }, 500)
    const first = render(<NavigationFreshness rendered={ON} />)
    nav.path = '/guide'
    first.rerender(<NavigationFreshness rendered={ON} />)
    await waitFor(() => expect(nav.refresh).toHaveBeenCalledTimes(1))
    first.unmount()

    nav.refresh.mockClear()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network')
      }),
    )
    const second = render(<NavigationFreshness rendered={ON} />)
    nav.path = '/messages'
    second.rerender(<NavigationFreshness rendered={ON} />)
    await waitFor(() => expect(nav.refresh).toHaveBeenCalledTimes(1))
  })

  it('compares with the latest render, so a refresh that caught up stops further refreshes', async () => {
    const off = { ...ON, forumEnabled: false }
    const fetchMock = answer(off)
    const { rerender } = render(<NavigationFreshness rendered={ON} />)
    // The layout re-rendered (after a refresh) and now shows the forum off.
    rerender(<NavigationFreshness rendered={off} />)
    nav.path = '/'
    rerender(<NavigationFreshness rendered={off} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 0))
    expect(nav.refresh).not.toHaveBeenCalled()
  })

  // ⚑ GPT review 2026-10-11: a stalled check must not leave stale forum controls on screen.
  it('treats a check that never answers as changed, after the deadline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    )
    const { rerender } = render(<NavigationFreshness rendered={ON} timeoutMs={20} />)
    nav.path = '/'
    rerender(<NavigationFreshness rendered={ON} timeoutMs={20} />)
    await waitFor(() => expect(nav.refresh).toHaveBeenCalledTimes(1))
  })

  it('treats a response whose body never arrives as changed, after the deadline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: () => new Promise(() => {}) }) as unknown as Response),
    )
    const { rerender } = render(<NavigationFreshness rendered={ON} timeoutMs={20} />)
    nav.path = '/'
    rerender(<NavigationFreshness rendered={ON} timeoutMs={20} />)
    await waitFor(() => expect(nav.refresh).toHaveBeenCalledTimes(1))
  })

  it('a check cancelled by a newer navigation does nothing; the newer one decides', async () => {
    let first = true
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      if (first) {
        first = false
        // Settles only when cancelled — and then as an abort, which must not refresh.
        return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError'))),
        )
      }
      return Promise.resolve(new Response(JSON.stringify(ON)))
    })
    vi.stubGlobal('fetch', fetchMock)
    const { rerender } = render(<NavigationFreshness rendered={ON} timeoutMs={60_000} />)
    nav.path = '/a'
    rerender(<NavigationFreshness rendered={ON} timeoutMs={60_000} />)
    nav.path = '/b'
    rerender(<NavigationFreshness rendered={ON} timeoutMs={60_000} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await new Promise((r) => setTimeout(r, 0))
    expect(nav.refresh).not.toHaveBeenCalled()
  })

  // ⚑ Back/Forward restore the PAGE from Next's client cache, which may be stale in ways no summary
  // shows (a redaction, new replies) — so history traversal always refreshes, without asking.
  it('always refreshes after Back/Forward, without a check', async () => {
    const fetchMock = answer(ON)
    const { rerender } = render(<NavigationFreshness rendered={ON} />)
    window.dispatchEvent(new PopStateEvent('popstate'))
    nav.path = '/discuss/7'
    rerender(<NavigationFreshness rendered={ON} />)
    expect(nav.refresh).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
    // The next ordinary navigation goes back to the cheap check.
    nav.path = '/'
    rerender(<NavigationFreshness rendered={ON} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 0))
    expect(nav.refresh).toHaveBeenCalledTimes(1)
  })

  // ⚑ The order observed in Chromium (e2e, 2026-10-11): the Navigation API's `navigate` (traverse),
  // then the restored route renders, and only then `popstate`.
  it('sees Back/Forward announced by the Navigation API before the route renders', async () => {
    const navigation = new EventTarget()
    Object.defineProperty(window, 'navigation', { value: navigation, configurable: true })
    try {
      const fetchMock = answer(ON)
      const { rerender } = render(<NavigationFreshness rendered={ON} />)
      const navigate = (navigationType: string) =>
        navigation.dispatchEvent(Object.assign(new Event('navigate'), { navigationType }))

      navigate('push')
      nav.path = '/discuss'
      rerender(<NavigationFreshness rendered={ON} />)
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
      await new Promise((r) => setTimeout(r, 0))
      expect(nav.refresh).not.toHaveBeenCalled()

      navigate('traverse')
      nav.path = '/discuss/7'
      rerender(<NavigationFreshness rendered={ON} />)
      expect(nav.refresh).toHaveBeenCalledTimes(1)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      delete (window as Window & { navigation?: EventTarget }).navigation
    }
  })

  // Without the Navigation API: Next's own popstate listener is registered BEFORE this one and renders
  // the restored route from inside the event, so this one must capture.
  it('sees Back/Forward even when an earlier listener renders the new route first', async () => {
    const fetchMock = answer(ON)
    let rerender: ((ui: React.ReactElement) => void) | undefined
    const routerLike = () => {
      nav.path = '/discuss/7'
      act(() => rerender?.(<NavigationFreshness rendered={ON} />))
    }
    window.addEventListener('popstate', routerLike)
    try {
      rerender = render(<NavigationFreshness rendered={ON} />).rerender
      window.dispatchEvent(new PopStateEvent('popstate'))
      expect(nav.refresh).toHaveBeenCalledTimes(1)
      await new Promise((r) => setTimeout(r, 0))
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('popstate', routerLike)
    }
  })
})
