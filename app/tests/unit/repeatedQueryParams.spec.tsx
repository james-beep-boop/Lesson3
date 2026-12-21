/**
 * A repeated query parameter (issue 1069): Next.js gives an array for `?q=a&q=b`, and these pages
 * used to call `.trim()` on it, which showed the error page. The catalogue uses the FIRST value, as
 * the browser's `URLSearchParams.get` does; a repeated `token` counts as no token.
 *
 * ⚑ THE DATA READS ARE STUBBED, NOT THE PAGES. The pages themselves run; the catalogue's reads would
 * need Postgres, so they return an empty catalogue and the test reads what the page hands its browser.
 */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import BrowsePage from '../../src/app/(frontend)/page'
import LibraryBrowser from '../../src/app/(frontend)/LibraryBrowser'
import ResetPasswordPage from '../../src/app/(frontend)/reset-password/page'
import VerifyEmailPage from '../../src/app/(frontend)/verify-email/page'
import { firstParam } from '../../src/lib/firstParam'

vi.mock('../../src/lib/schoolMetadata', () => ({ schoolPageMetadata: async () => ({}) }))
vi.mock('../../src/lib/session', () => ({
  requireUser: async () => ({
    payload: { find: async () => ({ docs: [] }), logger: { info: () => {} } },
    user: { id: 1, roles: ['siteAdmin'] },
  }),
}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('payload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('payload')>()),
  createLocalReq: async () => ({}),
}))
vi.mock('../../src/lib/systemFlags', () => ({ schoolNameForRender: async () => null }))
vi.mock('../../src/lib/personalFavorites', () => ({
  findPersonalFavorites: async () => ({ docs: [] }),
}))
vi.mock('../../src/lib/versionCounts', () => ({ versionCountsByPlan: async () => new Map() }))
vi.mock('../../src/lib/editRecovery/unsavedWork', () => ({ listUnsavedWork: async () => [] }))
vi.mock('../../src/lib/catalogueDeliverables', () => ({
  readCatalogueDeliverables: async () => new Map(),
}))
vi.mock('../../src/app/(frontend)/LibraryBrowser', () => ({ default: () => null }))

/** The filters the catalogue page hands its browser for `query`. */
async function catalogueFilters(query: Record<string, string | string[]>) {
  const page = (await BrowsePage({ searchParams: Promise.resolve(query) })) as React.ReactElement<{
    children: React.ReactNode
  }>
  const browser = React.Children.toArray(page.props.children).find(
    (child): child is React.ReactElement<{ initial: unknown }> =>
      React.isValidElement(child) && child.type === LibraryBrowser,
  )
  if (!browser) throw new Error('the catalogue page rendered no LibraryBrowser')
  return browser.props.initial
}

describe('firstParam', () => {
  it('reads the first value of a repeated parameter, like URLSearchParams.get', () => {
    expect(firstParam(['a', 'b'])).toBe('a')
    expect(firstParam(['', 'b'])).toBe('')
    expect(firstParam('a')).toBe('a')
    expect(firstParam([])).toBe('')
    expect(firstParam(undefined)).toBe('')
  })
})

describe('the catalogue with repeated parameters', () => {
  it('filters by the first value of each', async () => {
    expect(
      await catalogueFilters({
        q: [' a ', 'b'],
        subject: ['Biology', 'Chemistry'],
        grade: ['10', '11'],
        view: ['all', 'mine'],
      }),
    ).toEqual({ q: 'a', subject: 'Biology', grade: '10', view: 'all' })
  })

  it('still reads single values', async () => {
    expect(await catalogueFilters({ q: ' a ', grade: '12' })).toEqual({
      q: 'a',
      subject: '',
      grade: '12',
      view: '',
    })
  })
})

describe('a repeated token', () => {
  const tokens = ['first', 'second']

  it('shows the reset page’s "needs the link" message', async () => {
    const html = renderToStaticMarkup(
      await ResetPasswordPage({ searchParams: Promise.resolve({ token: tokens }) }),
    )
    expect(html).toContain('This page needs the link from your reset email.')
    expect(html).not.toContain('first')
  })

  it('shows the verify page’s "needs the link" message', async () => {
    const html = renderToStaticMarkup(
      await VerifyEmailPage({ searchParams: Promise.resolve({ token: tokens }) }),
    )
    expect(html).toContain('This page needs the link from your verification email.')
    expect(html).not.toContain('first')
  })
})
