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

import FirstSignInPage, {
  metadata as firstSignInMetadata,
} from '../../src/app/(frontend)/first-sign-in/page'
import ForgotPasswordPage, {
  metadata as forgotPasswordMetadata,
} from '../../src/app/(frontend)/forgot-password/page'
import LoginPage from '../../src/app/(frontend)/login/page'

const session = vi.hoisted(() => ({ user: null as { id: number; collection: 'users' } | null }))
vi.mock('../../src/lib/session', () => ({
  getSession: async () => ({ payload: null, user: session.user }),
}))
vi.mock('../../src/lib/editingAccessRequests', () => ({ teachingGridDue: () => false }))
vi.mock('../../src/lib/firstUserBootstrap', () => ({ hasRegisteredUsers: async () => true }))
vi.mock('../../src/lib/publicLibrary', () => ({ isPublicLibraryEnabled: () => false }))
const school = vi.hoisted(() => ({ online: true, classroom: true, name: null as string | null }))
vi.mock('../../src/lib/systemFlags', () => {
  const flags = () => ({
    forumEnabled: true,
    emailConfirmation: false,
    onlineSchool: school.online,
    classroomManager: school.classroom,
  })
  return {
    systemSettingsForRender: async () => ({ schoolName: school.name, flags: flags() }),
    systemFlagsForRender: async () => flags(),
  }
})
vi.mock('../../src/app/(frontend)/login/AuthPanel', () => ({
  AuthPanel: ({ next }: { next: string }) => <div data-return-path={next} />,
}))
vi.mock('../../src/app/(frontend)/login/SchoolSetupForm', () => ({ SchoolSetupForm: () => null }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({}),
  redirect: (path: string) => {
    throw new Error(`redirect to ${path}`)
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

describe('sign-in page wording and top bar', () => {
  afterEach(() => {
    session.user = null
    school.online = true
    school.classroom = true
    school.name = null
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

  it.each([true, false])(
    'shows the welcome and installed apps (classroom enabled: %s)',
    async (enabled) => {
      school.classroom = enabled
      const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }))
      const headline = inner(html, /<h1 class="login-headline title-accent">/, 'h1').replace(
        /<br\/>/g,
        ' ',
      )
      expect(headline).toBe('Great lessons. Ready to teach.')
      expect(html).toContain('<span class="brand">Boresha Learning</span>')
      expect(html).toContain('<h2>Content Manager</h2>')
      expect(html).toContain(
        'Find lesson plans and presentations, improve them, and share your changes.',
      )
      if (enabled) {
        expect(html).toContain(
          'Teach your classes, check what learners understand, and track their progress.',
        )
        expect(html.indexOf('<h2>Classroom Navigator</h2>')).toBeLessThan(
          html.indexOf('<h2>Content Manager</h2>'),
        )
        expect(html).toContain('<h2>Classroom Navigator</h2>')
      } else {
        expect(html).not.toContain('Classroom Navigator')
      }
      expect(html).not.toContain('Find, adapt, and download')
      expect(html).not.toContain('Better together')
    },
  )

  it.each([FirstSignInPage, ForgotPasswordPage])(
    'sends signed-in visitors to the home page (%#)',
    async (page) => {
      session.user = { id: 4, collection: 'users' }
      await expect(page()).rejects.toThrow(/^redirect to \/$/)
    },
  )

  it.each([
    [FirstSignInPage, firstSignInMetadata, 'First sign-in'],
    [ForgotPasswordPage, forgotPasswordMetadata, 'Forgot password'],
  ] as const)(
    'shares the brand strip and footer across the auth pages (%#)',
    async (page, metadata, title) => {
      const html = renderToStaticMarkup(await page())
      expect(html).toContain('<span class="brand">Boresha Learning</span>')
      expect(html).toContain('class="login-brandbar__logos"')
      expect(html).toContain('class="login-footer"')
      expect(html).toContain('class="app-version')
      expect(metadata.title.absolute).toBe(`${title} — Boresha Learning`)
    },
  )

  /** The header's logo row, and each logo's image attributes. */
  const logoRow = (html: string) => inner(html, /<div class="login-brandbar__logos">/, 'div')
  const LOGO_IMAGES = [
    '<img alt="ARES Education" src="/logos/ares-logo.png" width="255" height="136"/>',
    '<img alt="SeaVuria" src="/logos/seavuria-logo.png" width="855" height="136"/>',
  ]

  it.each([
    ['sign-in', () => LoginPage({ searchParams: Promise.resolve({}) })],
    ['first sign-in', FirstSignInPage],
    ['forgot password', ForgotPasswordPage],
  ])('%s: links the two logos to their sites, in a new tab', async (_name, page) => {
    const row = logoRow(renderToStaticMarkup(await page()))
    const linked = [...row.matchAll(/<a ([^>]*)>(.*?)<\/a>/g)].map(([, attrs, image]) => [
      attrs,
      image,
    ])
    expect(linked).toEqual([
      [
        'href="https://areseducation.org" target="_blank" rel="noopener noreferrer"',
        LOGO_IMAGES[0],
      ],
      ['href="https://www.seavuria.org" target="_blank" rel="noopener noreferrer"', LOGO_IMAGES[1]],
    ])
  })

  it.each([
    ['sign-in', () => LoginPage({ searchParams: Promise.resolve({}) })],
    ['first sign-in', FirstSignInPage],
    ['forgot password', ForgotPasswordPage],
  ])('%s: has the icon before the name, with an empty alt (issue 1305)', async (_name, page) => {
    expect(renderToStaticMarkup(await page())).toContain(
      '<img class="brand__icon" src="/logos/boresha-icon.svg" alt="" width="44" height="44"/>' +
        '<span class="brand">Boresha Learning</span>',
    )
  })

  it('shows the logos without links on an Offline school (issue 897)', async () => {
    school.online = false
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }))
    expect(logoRow(html)).toBe(LOGO_IMAGES.join(''))
  })

  it('has the line under the name, in two parts so a phone can drop the second', async () => {
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }))
    expect(inner(html, /<p class="login-brandbar__line">/, 'p')).toBe(
      'Guided CBE lessons and classroom tools' +
        '<span class="login-brandbar__more"> for secondary STEM.</span>',
    )
  })

  it('shows nothing in the school name spot when no name is set, and the name when one is', async () => {
    const page = async () =>
      inner(
        renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) })),
        /<div class="login-identity">/,
        'div',
      )
    expect(await page()).toBe('')
    school.name = 'Tsavo Secondary School'
    expect(await page()).toBe(
      '<h1 class="school-name school-name--heading">Tsavo Secondary School</h1>',
    )
  })

  it('keeps the version in the footer and drops the "By ARES Education and SeaVuria" line', async () => {
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({}) }))
    const footer = inner(html, /<footer class="login-footer">/, 'footer')
    expect(footer).toContain('class="app-version')
    expect(footer).not.toContain('ARES Education')
    expect(footer).not.toMatch(/seavuria/i)
    expect(footer).not.toContain('By ')
  })
})

describe('sign-in page stylesheet', () => {
  it('drops only the end of the line on a narrow screen, and never hides the logos or the icon', () => {
    const hidden: string[][] = []
    postcss.parse(frontendCss).walkDecls('display', (decl) => {
      const rule = decl.parent as postcss.Rule
      if (decl.value !== 'none' || !/login-brandbar|brand__icon/.test(rule.selector)) return
      hidden.push([(rule.parent as postcss.AtRule).params, rule.selector])
    })
    expect(hidden).toEqual([['(max-width: 960px)', '.login-brandbar__more']])
  })
})
