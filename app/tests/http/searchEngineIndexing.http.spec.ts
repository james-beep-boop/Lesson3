/**
 * Search engines are told not to list the site unless SEARCH_ENGINE_INDEXING=1 (issue 873).
 *
 * ⚑ WHY OVER THE WIRE: the header is added by a Node HTTP hook at server start, and the meta tag and
 * robots.txt come out of Next's metadata pipeline, so only the running build shows all three. The
 * two servers run the SAME image: `app` with the setting unset (the CI .env has no such line) and
 * `pdf-private` with it set to 1 (docker-compose.test.yml). Different answers from one image prove
 * the setting is read at runtime, not fixed while the image was built.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

const indexingOn = 'http://pdf-private:3000'

const ROBOTS_META = /<meta name="robots" content="noindex, nofollow"\s*\/?>/

// Pages, a redirect, the admin, Payload's REST API (ok, refused and unknown), static files and 404s.
// The proxy skips `/api/` and the icons, so these also prove the header does not depend on it.
const PATHS = [
  '/login',
  '/',
  '/manage',
  '/admin/collections/lesson-plans',
  '/api/users/me',
  '/api/resource-library',
  '/api/no-such-collection-873',
  '/icon.svg',
  '/favicon.ico',
  '/no-such-page-873',
  '/_next/static/no-such-file-873.js',
  '/robots.txt',
]

let fx: RoleFixture
let adminToken = ''
let editor = ''

beforeAll(async () => {
  fx = await setupRoleFixture()
  adminToken = await login(fx.users.siteAdmin.email, fx.password)
  editor = `/admin/collections/lesson-bundle-versions/${fx.version.id}`
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

describe('search engine indexing off (the default)', () => {
  it.each(PATHS)('%s sends X-Robots-Tag: noindex, nofollow', async (path) => {
    const res = await fetch(url(path), { redirect: 'manual' })
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
  })

  it('a 404 page sends the header', async () => {
    const res = await fetch(url('/no-such-page-873'), { redirect: 'manual' })
    expect(res.status).toBe(404)
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
  })

  it('the sign-in page has the robots meta tag', async () => {
    const res = await fetch(url('/login'))
    expect(res.status).toBe(200)
    expect(await res.text()).toMatch(ROBOTS_META)
  })

  it('the admin panel has the robots meta tag', async () => {
    const res = await fetch(url(editor), {
      redirect: 'manual',
      headers: { Authorization: `JWT ${adminToken}` },
    })
    expect(res.status).toBe(200)
    expect(await res.text()).toMatch(ROBOTS_META)
  })

  it('robots.txt disallows everything', async () => {
    const res = await fetch(url('/robots.txt'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/plain')
    const body = await res.text()
    expect(body).toMatch(/^User-agent: \*$/im) // Next writes `User-Agent`
    expect(body).toMatch(/^Disallow: \/$/m)
    expect(body).not.toMatch(/^Allow:/m)
  })
})

describe('search engine indexing on (SEARCH_ENGINE_INDEXING=1)', () => {
  it.each(PATHS)('%s sends no X-Robots-Tag', async (path) => {
    const res = await fetch(`${indexingOn}${path}`, { redirect: 'manual' })
    expect(res.headers.get('x-robots-tag')).toBeNull()
  })

  it('the sign-in page has no robots meta tag', async () => {
    const res = await fetch(`${indexingOn}/login`)
    expect(res.status).toBe(200)
    expect(await res.text()).not.toMatch(/<meta name="robots"/)
  })

  it('the admin panel has no robots meta tag', async () => {
    const res = await fetch(`${indexingOn}${editor}`, {
      redirect: 'manual',
      headers: { Authorization: `JWT ${adminToken}` },
    })
    expect(res.status).toBe(200)
    expect(await res.text()).not.toMatch(/<meta name="robots"/)
  })

  it('robots.txt allows everything', async () => {
    const res = await fetch(`${indexingOn}/robots.txt`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/plain')
    const body = await res.text()
    expect(body).toMatch(/^User-agent: \*$/im) // Next writes `User-Agent`
    expect(body).toMatch(/^Allow: \/$/m)
    expect(body).not.toMatch(/^Disallow:/m)
  })
})
