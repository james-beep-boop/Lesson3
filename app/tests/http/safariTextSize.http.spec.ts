/**
 * iOS Safari text sizing in the PRODUCTION build (issue 621), over the wire against the running app.
 *
 * The source had `-webkit-text-size-adjust: 100%` and `text-size-adjust: 100%` in one `html` rule, but
 * Next.js / Turbopack (seen on 16.4.6, workaround kept on 16.5.1) emitted only the standard and `-moz-` forms. iOS WebKit reads only the
 * prefixed one, so it stayed at `auto` and inflated headings in phone landscape (16px became 24px).
 * Both shared stylesheets now repeat the prefixed form in an `@supports` block. A source check cannot
 * see what the build drops, so this reads the CSS the app actually serves on each surface.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

let fx: RoleFixture
let adminToken: string

beforeAll(async () => {
  fx = await setupRoleFixture()
  adminToken = await login(fx.users.siteAdmin.email, fx.password)
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

/**
 * Every stylesheet the page links, concatenated. Redirects are refused: a rejected admin request
 * would otherwise land on the frontend login and be checked with the frontend's CSS. The admin
 * request authenticates with `Authorization: JWT …`, like the rest of `tests/http` (no CSRF origin
 * check applies to token auth).
 */
async function servedCss(path: string, token?: string): Promise<string> {
  const res = await fetch(url(path), {
    redirect: 'manual',
    headers: token ? { Authorization: `JWT ${token}` } : {},
  })
  expect(res.status, `${path} status (a redirect means the page was not served)`).toBe(200)
  const html = await res.text()
  const hrefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*>/g)]
    .map((m) => /href="([^"]+)"/.exec(m[0])?.[1])
    .filter((h): h is string => !!h)
  expect(hrefs.length, `${path} links at least one stylesheet`).toBeGreaterThan(0)
  const sheets = await Promise.all(
    hrefs.map(async (h) => {
      const sheet = await fetch(url(h.replace(/&amp;/g, '&')))
      expect(sheet.status, h).toBe(200)
      return sheet.text()
    }),
  )
  return sheets.join('\n')
}

// A declaration, not a condition: `@supports (-webkit-text-size-adjust:100%)` alone must not pass.
const PREFIXED = /[{;]\s*-webkit-text-size-adjust\s*:\s*100%/
const STANDARD = /[{;]\s*text-size-adjust\s*:\s*100%/

describe('production CSS keeps the iOS Safari text-size declaration', () => {
  // The admin surface is the editors, which need a signed-in request.
  // Each surface's CSS must also carry a class only its own stylesheet defines, so a page from the
  // other surface cannot pass for it.
  for (const [surface, path, signedIn, own, other] of [
    ['frontend (styles.css)', () => '/login', false, '.share-menu', '.lesson-controls-wrap'],
    [
      'admin (custom.scss)',
      () => `/admin/collections/lesson-bundle-versions/${fx.version.id}`,
      true,
      '.lesson-controls-wrap',
      '.share-menu',
    ],
  ] as const) {
    it(`${surface}: prefixed and standard 100% both served`, async () => {
      const css = await servedCss(path(), signedIn ? adminToken : undefined)
      expect(css, `${surface} serves its own stylesheet`).toContain(own)
      expect(css, `${surface} does not serve the other surface's stylesheet`).not.toContain(other)
      expect(css).toMatch(PREFIXED)
      expect(css).toMatch(STANDARD)
      expect(css).not.toMatch(/text-size-adjust\s*:\s*none/)
    })
  }
})
