/**
 * The sign-in page (issue 842), rendered for real: the page component runs and its markup is read.
 *
 * ⚑ THE DATA READS ARE STUBBED, NOT THE PAGE. The session, settings and first-user reads need
 * Postgres, which the unit suite does not have. Everything the page itself renders is real, and the
 * stylesheet is read from disk, so the wording, the top-bar links, the footer and the phone rule are
 * checked against the code that ships. The same wording is also checked in `e2e/schoolName`, which
 * CI runs against a live server.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { renderToStaticMarkup } from 'react-dom/server'
import postcss from 'postcss'
import { afterEach, describe, expect, it, vi } from 'vitest'

import LoginPage from '../../src/app/(frontend)/login/page'
import { stylesheetSelectors } from '../helpers/cssSelectors.js'

vi.mock('../../src/lib/schoolMetadata', () => ({ schoolPageMetadata: async () => ({}) }))
vi.mock('../../src/lib/session', () => ({
  getSession: async () => ({ payload: null, user: null }),
}))
vi.mock('../../src/lib/editingAccessRequests', () => ({ teachingGridDue: () => false }))
vi.mock('../../src/lib/firstUserBootstrap', () => ({ hasRegisteredUsers: async () => true }))
vi.mock('../../src/lib/publicLibrary', () => ({ isPublicLibraryEnabled: () => false }))
const school = vi.hoisted(() => ({ online: true }))
vi.mock('../../src/lib/systemFlags', () => ({
  systemSettingsForRender: async () => ({
    schoolName: null,
    flags: { forumEnabled: true, emailConfirmation: false, onlineSchool: school.online },
  }),
}))
vi.mock('../../src/app/(frontend)/login/AuthPanel', () => ({
  AuthPanel: ({ next }: { next: string }) => <div data-return-path={next} />,
}))
vi.mock('../../src/app/(frontend)/login/SchoolSetupForm', () => ({ SchoolSetupForm: () => null }))
vi.mock('next/navigation', () => ({
  redirect: () => {
    throw new Error('the sign-in page should not redirect in this test')
  },
}))

const here = dirname(fileURLToPath(import.meta.url))
const frontendCss = readFileSync(resolve(here, '../../src/app/(frontend)/styles.css'), 'utf8')

/** The element's inner HTML, or a failure that names the element. */
function inner(html: string, open: RegExp, tag: string): string {
  const match = html.match(new RegExp(`${open.source}([\\s\\S]*?)</${tag}>`))
  if (!match) throw new Error(`the sign-in page has no <${tag}> matching ${open.source}`)
  return match[1]
}

/** The attributes and text of each link inside `html`. */
function links(html: string) {
  return [...html.matchAll(/<a ([^>]*)>([^<]*)<\/a>/g)].map(([, attrs, text]) => {
    const attr = (name: string) => attrs.match(new RegExp(`${name}="([^"]*)"`))?.[1]
    return { text, href: attr('href'), target: attr('target'), rel: attr('rel') }
  })
}

describe('sign-in page wording and top bar', () => {
  afterEach(() => {
    school.online = true
  })

  it.each([
    [{ redirect: '/collections/users/3' }, '/admin/collections/users/3'],
    [{ redirect: '/admin/collections/users/3' }, '/admin/collections/users/3'],
    [{ redirect: '?open=users.access' }, '/admin/?open=users.access'],
    [{ redirect: '/admin' }, '/admin'],
    [{ redirect: '//elsewhere.example' }, '/'],
    [{ redirect: '/\\elsewhere.example' }, '/'],
    [{ redirect: 'https://elsewhere.example' }, '/'],
    [{ redirect: '/%2e%2e/login' }, '/'],
    [{ redirect: ['/admin', '/admin/collections/users'] }, '/'],
    [{ next: '/lessons/5#lesson-2', redirect: '/admin' }, '/lessons/5#lesson-2'],
    [{ next: '//elsewhere.example', redirect: '/admin' }, '/admin'],
  ])('passes the safe return path for %o to the sign-in form', async (params, dest) => {
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(params) }))
    expect(html).toContain(`data-return-path="${dest}"`)
  })

  it('reads "Great lessons. Ready to teach." and the lead line about lesson plans and presentations', async () => {
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }))
    const headline = inner(html, /<h1 class="login-headline title-accent">/, 'h1').replace(
      /<br\/>/g,
      ' ',
    )
    expect(headline).toBe('Great lessons. Ready to teach.')
    expect(inner(html, /<p class="login-lead">/, 'p')).toBe(
      'Find, adapt, and download lesson plans and presentations for your classroom.',
    )
  })

  it('links "ARES Education" and "Seavuria" in the top bar to their sites, in a new tab', async () => {
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }))
    const credit = inner(html, /<span class="login-brandbar__credit">/, 'span')
    expect(links(credit)).toEqual([
      {
        text: 'ARES Education',
        href: 'https://areseducation.org',
        target: '_blank',
        rel: 'noopener noreferrer',
      },
      {
        text: 'Seavuria',
        href: 'https://www.seavuria.org',
        target: '_blank',
        rel: 'noopener noreferrer',
      },
    ])
    // The "&" between the two stays plain text, not a link.
    expect(credit).toContain(' &amp; ')
  })

  it('shows the credit as plain text, without links, on an Offline school (issue 897)', async () => {
    school.online = false
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }))
    const credit = inner(html, /<span class="login-brandbar__credit">/, 'span')
    expect(links(credit)).toEqual([])
    expect(credit).not.toContain('<a')
    expect(credit.replace(/<!-- -->/g, '')).toBe('ARES Education &amp; Seavuria')
  })

  it('keeps the version in the footer and drops the "By ARES Education and Seavuria" line', async () => {
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }))
    const footer = inner(html, /<footer class="login-footer">/, 'footer')
    expect(footer).toContain('class="app-version')
    expect(footer).not.toContain('ARES Education')
    expect(footer).not.toContain('Seavuria')
    expect(footer).not.toContain('By ')
  })
})

describe('sign-in page stylesheet', () => {
  it('underlines the top-bar links on hover and focus, and never hides the credit', () => {
    const selectors = stylesheetSelectors(frontendCss)
    expect(selectors).toContain('.login-brandbar__credit a:hover')
    expect(selectors).toContain('.login-brandbar__credit a:focus-visible')
    // The credit was hidden on narrow screens when the footer repeated the links. The footer no
    // longer does, so no rule may hide the credit at any width.
    const hidden: string[] = []
    postcss.parse(frontendCss).walkRules((rule) => {
      rule.walkDecls('display', (decl) => {
        if (decl.value === 'none' && rule.selectors.includes('.login-brandbar__credit'))
          hidden.push(rule.selector)
      })
    })
    expect(hidden).toEqual([])
  })
})
