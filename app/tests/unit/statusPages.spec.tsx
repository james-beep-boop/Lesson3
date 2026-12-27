// @vitest-environment jsdom
/**
 * The App's "Something went wrong" pages and loading placeholder (issue 631).
 *
 * The load-bearing assertions:
 * - the error's message, digest and stack never reach the reader;
 * - Try again calls Next's `retry()` (a fresh server render), never `reset()` alone, which replays
 *   the failed render;
 * - a failure in the site shell (the header) is caught inside the App's own layout;
 * - the placeholder appears only for a slow navigation to the catalogue, a lesson or a comparison.
 *
 * The not-found page's words are checked here; its status and routing in
 * `tests/e2e/statusPages.e2e.spec.ts`.
 */
import React from 'react'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime'

const nav = vi.hoisted(() => ({ pathname: '/', search: '' }))
vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
}))

vi.mock('@/lib/session', () => ({ getSession: async () => ({ user: { id: 1 } }) }))

import NotFound from '@/app/(frontend)/not-found'
import LessonPlanNotFound from '@/app/(frontend)/lessons/[id]/not-found'
import NotFoundPage from '@/components/NotFoundPage'
import ErrorPage from '@/app/(frontend)/error'
import AppMain, { PLACEHOLDER_DELAY_MS } from '@/components/AppMain'
import SiteShellBoundary from '@/components/SiteShellBoundary'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const HEADING = 'Something went wrong on our side.'
const ADVICE = 'Please try again. If it keeps happening, tell your site administrator.'

/** An error carrying everything that must stay hidden. */
function leakyError(): Error & { digest: string } {
  const error = new Error('relation "secret_table" does not exist') as Error & { digest: string }
  error.digest = 'digest-4242'
  error.stack = 'Error: at query (/app/src/lib/hidden.ts:12:3)'
  return error
}

function expectFriendlyError(container: HTMLElement) {
  expect(screen.getByRole('heading', { level: 1, name: HEADING })).toBeTruthy()
  expect(screen.getByText(ADVICE)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Back to lesson plans' }).getAttribute('href')).toBe('/')
  const text = container.innerHTML
  expect(text).not.toContain('secret_table')
  expect(text).not.toContain('digest-4242')
  expect(text).not.toContain('hidden.ts')
}

describe('error page (a failed reader page, inside the site header)', () => {
  it('says what happened in plain words, and Try again asks for a fresh render', () => {
    const reset = vi.fn()
    const retry = vi.fn()
    const { container } = render(<ErrorPage error={leakyError()} reset={reset} retry={retry} />)

    expectFriendlyError(container)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(reset).not.toHaveBeenCalled()
  })
})

describe('not-found page', () => {
  it.each([
    ['an unknown page', NotFound, 'page'],
    ['a missing lesson plan', LessonPlanNotFound, 'lesson plan'],
  ] as const)('names what is missing for %s', async (_label, Page, what) => {
    const element = Page()
    expect(element.type).toBe(NotFoundPage)
    render(await NotFoundPage(element.props))
    expect(screen.getByRole('heading', { level: 1, name: "We can't find that page." })).toBeTruthy()
    expect(
      screen.getByText(`The link may be wrong, or the ${what} may have been removed.`),
    ).toBeTruthy()
  })
})

describe('site shell boundary (a failed site header)', () => {
  let failing = true
  function Header(): React.ReactNode {
    if (failing) throw leakyError()
    return <p>Header is back</p>
  }

  beforeEach(() => {
    failing = true
    // React reports the caught error to the console; that noise is expected here.
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('shows the friendly page instead of a blank one, and Try again refreshes the route', () => {
    const refresh = vi.fn(() => {
      failing = false
    })
    const { container } = render(
      <AppRouterContext.Provider value={{ refresh } as never}>
        <SiteShellBoundary>
          <Header />
        </SiteShellBoundary>
      </AppRouterContext.Provider>,
    )

    expectFriendlyError(container)
    expect(screen.getByText('Content Manager')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Header is back')).toBeTruthy()
  })
})

describe('loading placeholder (AppMain)', () => {
  beforeEach(() => {
    nav.pathname = '/'
    nav.search = ''
    window.history.replaceState(null, '', '/')
    vi.useFakeTimers()
  })

  function renderMain(links: string[]) {
    return render(
      <AppMain>
        <h1>Current page</h1>
        {links.map((href) => (
          <a key={href} href={href} onClick={(event) => event.preventDefault()}>
            {href}
          </a>
        ))}
      </AppMain>,
    )
  }

  const placeholder = () => screen.queryByRole('status')

  it.each(['/lessons/12', '/lessons/12/compare', '/lessons/12?version=7', '/decks/3/compare'])(
    'a slow navigation to %s shows the placeholder in place of the page',
    (href) => {
      // Reading an older version of the same lesson, so every link below leads somewhere new.
      window.history.replaceState(null, '', '/lessons/12?version=3')
      nav.pathname = '/lessons/12'
      nav.search = 'version=3'
      renderMain([href])
      fireEvent.click(screen.getByText(href))
      expect(placeholder()).toBeNull()

      act(() => vi.advanceTimersByTime(PLACEHOLDER_DELAY_MS))
      expect(placeholder()?.textContent).toBe('Loading…')
      expect(
        screen.getByRole('heading', { name: 'Current page', hidden: true }).closest('main'),
      ).toHaveProperty('hidden', true)
    },
  )

  it('a navigation to the catalogue shows it too', () => {
    window.history.replaceState(null, '', '/guide')
    nav.pathname = '/guide'
    renderMain(['/'])
    fireEvent.click(screen.getByText('/'))
    act(() => vi.advanceTimersByTime(PLACEHOLDER_DELAY_MS))
    expect(placeholder()).not.toBeNull()
  })

  it('a page that arrives quickly never shows it', () => {
    const { rerender } = renderMain(['/lessons/12'])
    fireEvent.click(screen.getByText('/lessons/12'))
    act(() => vi.advanceTimersByTime(PLACEHOLDER_DELAY_MS - 50))
    nav.pathname = '/lessons/12'
    rerender(
      <AppMain>
        <h1>Lesson</h1>
      </AppMain>,
    )
    act(() => vi.advanceTimersByTime(1000))
    expect(placeholder()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Lesson' })).toBeTruthy()
  })

  it('goes away when the new page arrives', () => {
    const { rerender } = renderMain(['/lessons/12'])
    fireEvent.click(screen.getByText('/lessons/12'))
    act(() => vi.advanceTimersByTime(PLACEHOLDER_DELAY_MS))
    expect(placeholder()).not.toBeNull()
    nav.pathname = '/lessons/12'
    rerender(
      <AppMain>
        <h1>Lesson</h1>
      </AppMain>,
    )
    expect(placeholder()).toBeNull()
  })

  it('is gone when the reader comes Back to a page the browser kept', () => {
    renderMain(['/lessons/12'])
    fireEvent.click(screen.getByText('/lessons/12'))
    act(() => vi.advanceTimersByTime(PLACEHOLDER_DELAY_MS))
    expect(placeholder()).not.toBeNull()
    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    })
    expect(placeholder()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Current page' })).toBeTruthy()
  })

  it.each([
    ['another page', '/guide', {}],
    ['the same page', '/', {}],
    ['a new tab', '/lessons/12', { ctrlKey: true }],
    ['another site', 'https://example.org/lessons/12', {}],
  ])('a link to %s does not show it', (_label, href, modifiers) => {
    renderMain([href])
    fireEvent.click(screen.getByText(href), modifiers)
    act(() => vi.advanceTimersByTime(PLACEHOLDER_DELAY_MS * 2))
    expect(placeholder()).toBeNull()
  })
})
