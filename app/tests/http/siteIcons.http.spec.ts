/**
 * The tab icon over the wire, against the built app: a Payload editor and a normal App page declare
 * exactly the chosen icon, Payload's default favicons are absent (including the dark-mode one, which
 * Payload used to offer with a `prefers-color-scheme` media query), and each icon URL answers without
 * sign-in with the image type it declares.
 *
 * ⚑ WHY OVER THE WIRE: the link tags are produced by Next's metadata pipeline and by Payload's admin
 * metadata at request time. A source scan of the wiring cannot see either, so this runs the real
 * server. The SVG and PNG are also checked unauthenticated: the proxy gates non-excluded paths on
 * Payload startup, so a broken public path would show up here, not in a unit test.
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest'

import { SITE_ICONS } from '../../src/app/siteIcons'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

type Attrs = Record<string, string>

const expectedIcons = SITE_ICONS as Array<{ url: string; type: string; sizes?: string }>

/** Every `<link rel="icon …">` in an HTML document, as attribute maps. */
function iconLinks(html: string): Attrs[] {
  return [...html.matchAll(/<link\b[^>]*>/gi)]
    .map((tag) =>
      Object.fromEntries([...tag[0].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1]!, a[2]!])),
    )
    .filter((attrs) => (attrs.rel ?? '').split(/\s+/).includes('icon'))
}

/** Asserts the page offers exactly the chosen icons: same URLs, same types, no media variant. */
function expectOnlyChosenIcons(html: string, page: string): void {
  const links = iconLinks(html)
  expect(links.length, `icon links on ${page}`).toBe(expectedIcons.length)
  expectedIcons.forEach((icon, i) => {
    const link = links[i]!
    expect(link.href, `icon href on ${page}`).toBe(icon.url)
    expect(link.type, `icon type on ${page}`).toBe(icon.type)
    if (icon.sizes) expect(link.sizes, `icon sizes on ${page}`).toBe(icon.sizes)
    // Payload's light/dark favicons carried `media="(prefers-color-scheme: dark)"`. Any media
    // attribute means a variant is back.
    expect(link.media, `icon media on ${page}`).toBeUndefined()
  })
}

let fx: RoleFixture
let teacherToken = ''
let adminToken = ''

beforeAll(async () => {
  fx = await setupRoleFixture()
  teacherToken = await login(fx.users.teacher.email, fx.password)
  adminToken = await login(fx.users.siteAdmin.email, fx.password)
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

describe('tab icon in a production build', () => {
  it('the signed-out sign-in page offers exactly the chosen icon', async () => {
    const res = await fetch(url('/login'))
    expect(res.status).toBe(200)
    expectOnlyChosenIcons(await res.text(), '/login')
  })

  it('a normal App page (signed in) offers exactly the chosen icon', async () => {
    const res = await fetch(url('/'), {
      redirect: 'manual',
      headers: { Authorization: `JWT ${teacherToken}` },
    })
    expect(res.status).toBe(200)
    expectOnlyChosenIcons(await res.text(), '/')
  })

  it('a Payload editor (signed in) offers exactly the chosen icon', async () => {
    const editor = `/admin/collections/lesson-bundle-versions/${fx.version.id}`
    const res = await fetch(url(editor), {
      redirect: 'manual',
      headers: { Authorization: `JWT ${adminToken}` },
    })
    expect(res.status).toBe(200)
    expectOnlyChosenIcons(await res.text(), editor)
  })

  it.each([
    ...expectedIcons.map((icon) => [icon.url, icon.type] as const),
    ['/favicon.ico', 'image/x-icon'] as const,
  ])('%s answers without sign-in as %s', async (path, type) => {
    const res = await fetch(url(path))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain(type)
  })
})
