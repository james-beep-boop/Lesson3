/**
 * "Check for newer versions from this phone or computer" (issue 900) in a real browser at 360px, with a
 * stubbed Kenya Lessons `versions.json`. Shown only on Offline schools, in Manage → System → Update
 * and on the setup page, and nothing is fetched before the tap.
 */
import { expect, test, type Page, type Request } from '@playwright/test'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setOnlineSchool, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

const VERSIONS_URL = 'https://kenyalessons.org/versions.json'
const BUTTON = 'Check for newer versions from this phone or computer'

let fx: RoleFixture
let originalOnline: boolean

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  originalOnline = await setOnlineSchool(fx.payload, false)
})

test.afterAll(async () => {
  if (fx) await setOnlineSchool(fx.payload, originalOnline)
  await fx?.teardown()
})

/** Serves a stubbed list newer than anything a test server has, and records each request for it. */
async function stubVersions(page: Page) {
  const requests: Request[] = []
  await page.route(VERSIONS_URL, (route) => {
    requests.push(route.request())
    return route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: {
        materials: { id: 'Future release', date: '2099-12-10', size: 1_700_000_000 },
        app: { version: '99.1', date: '2099-12-12', size: 1_000_000_000 },
      },
    })
  })
  return requests
}

/** Where the check appears, and something that shows the page has loaded either way. */
const pages = [
  ['Manage → Update Content Manager', '/manage?open=system.update', 'Open update'],
  ['the setup page', '/setup', 'Set up this school'],
] as const

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 })
})

for (const [where, path, loaded] of pages) {
  test(`an Offline school checks from the phone only after the tap, in ${where}`, async ({
    page,
  }) => {
    await setOnlineSchool(fx.payload, false)
    const requests = await stubVersions(page)
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}${path}`)

    const button = page.getByRole('button', { name: BUTTON })
    await expect(button).toBeVisible()
    await expect(page.getByText('Uses about 5 KB of data.')).toBeVisible()
    await page.waitForTimeout(1000)
    expect(requests, 'nothing is fetched before the tap').toHaveLength(0)

    await button.click()
    await expect(
      page.getByText(/^Newer teaching materials exist \(10 Dec 2099, 1\.7 GB\)\./),
    ).toBeVisible()
    expect(requests).toHaveLength(1)
    const headers = await requests[0]!.allHeaders()
    expect(headers.cookie).toBeUndefined()
    expect(headers.referer).toBeUndefined()
    expect(requests[0]!.url()).toBe(VERSIONS_URL)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  })

  test(`an Online school shows no phone check in ${where}`, async ({ page }) => {
    await setOnlineSchool(fx.payload, true)
    const requests = await stubVersions(page)
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}${path}`)
    await expect(page.getByText(loaded, { exact: true }).first()).toBeVisible()
    await page.waitForTimeout(1000)
    await expect(page.getByRole('button', { name: BUTTON })).toHaveCount(0)
    expect(requests).toHaveLength(0)
  })
}
