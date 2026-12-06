// @vitest-environment jsdom
/**
 * The App's "Something went wrong" pages and loading placeholder (issue 631).
 *
 * The load-bearing assertions are the NEGATIVE ones: the error's message, digest and stack never
 * reach the reader, on either error page. The not-found page reads the session, so it is covered by
 * `tests/e2e/statusPages.e2e.spec.ts` against the real server instead.
 */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

import ErrorPage from '@/app/(frontend)/error'
import GlobalError from '@/app/global-error'
import PagePlaceholder from '@/components/PagePlaceholder'

afterEach(cleanup)

const HEADING = 'Something went wrong on our side.'
const ADVICE = 'Please try again. If it keeps happening, tell your site administrator.'

/** An error carrying everything that must stay hidden. */
function leakyError(): Error & { digest: string } {
  const error = new Error('relation "secret_table" does not exist') as Error & { digest: string }
  error.digest = 'digest-4242'
  error.stack = 'Error: at query (/app/src/lib/hidden.ts:12:3)'
  return error
}

function expectNothingLeaked(text: string) {
  expect(text).not.toContain('secret_table')
  expect(text).not.toContain('digest-4242')
  expect(text).not.toContain('hidden.ts')
}

describe('error page (inside the site header)', () => {
  it('says what happened in plain words and offers Try again and Back to lesson plans', () => {
    const reset = vi.fn()
    const { container } = render(<ErrorPage error={leakyError()} reset={reset} />)

    expect(screen.getByRole('heading', { level: 1, name: HEADING })).toBeTruthy()
    expect(screen.getByText(ADVICE)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Back to lesson plans' }).getAttribute('href')).toBe(
      '/',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(reset).toHaveBeenCalledTimes(1)

    expectNothingLeaked(container.innerHTML)
  })
})

describe('global error page (a failed root layout, the site header included)', () => {
  it('renders a whole document with the same words and no error details', () => {
    const html = renderToStaticMarkup(<GlobalError error={leakyError()} reset={() => {}} />)

    expect(html).toContain('<html lang="en">')
    expect(html).toContain(HEADING)
    expect(html).toContain(ADVICE)
    expect(html).toMatch(/<button[^>]*>Try again<\/button>/)
    expect(html).toMatch(/<a href="\/"[^>]*>Back to lesson plans<\/a>/)
    expectNothingLeaked(html)
  })

  it('loads nothing from another server', () => {
    const html = renderToStaticMarkup(<GlobalError error={leakyError()} reset={() => {}} />)
    expect(html).not.toMatch(/https?:\/\//)
    expect(html).not.toMatch(/<(script|link|img)\b/)
  })
})

describe('loading placeholder', () => {
  it('is a status region that says Loading… and nothing else to a screen reader', () => {
    render(<PagePlaceholder />)
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('Loading…')
    expect(status.querySelectorAll('.page-placeholder__bar').length).toBeGreaterThan(0)
  })
})
