/**
 * The Technician guide (issue 867): docs/OPS.md Part 1 at /guide/technician, for Site administrators
 * only. The page is requested as each kind of user; every link in the task table must land on its
 * section, at phone width, without the page scrolling sideways. Links to it show for Site
 * administrators in the Guide and in Manage → System, and not for a Subject-grade administrator.
 */
import { expect, test } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
test.beforeAll(async () => {
  fx = await setupRoleFixture()
})
test.afterAll(async () => {
  await fx?.teardown()
})

const PATH = '/guide/technician'

test('a signed-out visitor is sent to sign in', async ({ page }) => {
  await page.goto(`${BASE}${PATH}`)
  await expect(page).toHaveURL(/\/login\?next=%2Fguide%2Ftechnician$/)
})

for (const [role, label] of [
  ['teacher', 'Teacher'],
  ['editor', 'Teacher with editing access'],
  ['subjectAdmin', 'Subject-grade administrator'],
] as const) {
  test(`a ${label} gets 404`, async ({ page }) => {
    await loginAs(page, fx, role)
    expect((await page.goto(`${BASE}${PATH}`))?.status()).toBe(404)
    await expect(page.getByText('Technician guide')).toHaveCount(0)
  })
}

test('a Site administrator reads Part 1 at 360px, and each task link lands on its section', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await loginAs(page, fx, 'siteAdmin')
  expect((await page.goto(`${BASE}${PATH}`))?.status()).toBe(200)
  await expect(page.getByRole('heading', { level: 1, name: 'Technician guide' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to the Guide' })).toHaveAttribute(
    'href',
    '/guide',
  )
  await expect(
    page.getByRole('heading', { name: 'Prepare a machine for another school' }),
  ).toBeVisible()
  await expect(page.getByText('Technical reference (ARES operator)')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.setViewportSize({ width: 320, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await page.setViewportSize({ width: 360, height: 800 })

  const links = page.locator('.guide-manual table').first().locator('a[href^="#"]')
  const count = await links.count()
  expect(count).toBeGreaterThanOrEqual(8)
  for (let i = 0; i < count; i++) {
    const href = (await links.nth(i).getAttribute('href'))!
    await page.evaluate(() => window.scrollTo(0, 0))
    await links.nth(i).click()
    await expect(page).toHaveURL(new RegExp(`${href}$`))
    await expect(page.locator(href)).toBeInViewport()
  }
})

test('a Site administrator finds the links in the Guide and in Manage', async ({ page }) => {
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/guide?open=manage&at=manage.backups`)
  await expect(page.getByRole('link', { name: 'Technician guide' })).toHaveAttribute('href', PATH)

  await page.goto(`${BASE}/manage?open=system.deployment,system.backups`)
  const links = page.getByRole('link', { name: 'Technician guide' })
  await expect(links.first()).toHaveAttribute('href', PATH)
  await expect(page.locator(`a[href="${PATH}#recover-lost-data"]`)).toBeVisible()
})

test('a Subject-grade administrator sees no link to it', async ({ page }) => {
  await loginAs(page, fx, 'subjectAdmin')
  await page.goto(`${BASE}/guide?open=manage`)
  await expect(page.locator('#manage')).toBeVisible()
  await expect(page.locator(`a[href^="${PATH}"]`)).toHaveCount(0)
  await page.goto(`${BASE}/manage`)
  await expect(page.locator(`a[href^="${PATH}"]`)).toHaveCount(0)
})
