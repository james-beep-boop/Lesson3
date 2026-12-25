/**
 * Help links from Manage to the Guide, and Open in Manage links back (issue 885). Each Help link
 * opens in a new tab on its Guide section, open; each Open in Manage link lands on its Manage panel,
 * open. The full list of links and who sees them is pinned in `tests/unit/helpLinks.spec.tsx`.
 */
import { expect, test, type Page } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
test.beforeAll(async () => {
  fx = await setupRoleFixture()
})
test.afterAll(async () => {
  await fx?.teardown()
})

/** A Guide section's heading button (its id has a dot, so it is matched as an attribute). */
const guideTrigger = (page: Page, section: string) =>
  page.locator(`[id="guide-trigger-${section}"]`)

for (const [role, panel, title, section] of [
  ['siteAdmin', 'system.backups', 'Backups', 'manage.backups'],
  ['siteAdmin', 'usage', 'Usage', 'manage.usage'],
  ['subjectAdmin', 'usage', 'Usage', 'manage.usage'],
  ['siteAdmin', 'system.term-dates', 'Term dates', 'manage.system'],
] as const) {
  test(`${role}: Help on Manage → ${title} opens the Guide's ${section} section`, async ({
    page,
    context,
  }) => {
    await loginAs(page, fx, role)
    await page.goto(`${BASE}/manage?open=${panel}`)
    const help = page.getByRole('link', { name: `Help with ${title}, opens in a new tab` })
    await expect(help).toBeVisible()
    await expect(help).toHaveAttribute('href', `/guide?open=manage&at=${section}`)

    const [guide] = await Promise.all([context.waitForEvent('page'), help.click()])
    await guide.waitForLoadState()
    await expect(guide).toHaveURL(`${BASE}/guide?open=manage&at=${section}`)
    await expect(guideTrigger(guide, section)).toHaveAttribute('aria-expanded', 'true')
    await expect(guideTrigger(guide, section)).toBeFocused()
  })
}

for (const [section, panel] of [
  ['manage.backups', 'Backups'],
  ['manage.usage', 'Usage'],
] as const) {
  test(`Open in Manage from the Guide's ${section} section opens Manage → ${panel}`, async ({
    page,
  }) => {
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/guide?at=${section}`)
    await page.locator(`[id="${section}"]`).getByRole('link', { name: 'Open in Manage' }).click()
    await expect(page).toHaveURL(/\/manage/)
    await expect(page.getByRole('button', { name: panel, exact: true })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })
}

test('a Teacher with editing access sees no Open in Manage link in the Guide', async ({ page }) => {
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}/guide`)
  await expect(page.getByRole('link', { name: 'Open in Manage' })).toHaveCount(0)
})
