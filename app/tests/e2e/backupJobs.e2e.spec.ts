import { test, expect } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { panelRegion } from '../helpers/manageUi'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
test.beforeAll(async () => {
  fx = await setupRoleFixture()
})
test.afterAll(async () => {
  if (fx) {
    await fx.payload.delete({
      collection: 'backup-jobs',
      where: { actorId: { equals: fx.users.siteAdmin.id } },
    })
    await fx.teardown()
  }
})

for (const width of [360, 1280]) {
  test(`backup and check from Manage at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await loginAs(page, fx, 'siteAdmin')
    const ready = page.waitForResponse((response) =>
      response.url().endsWith('/api/backup-control/recent'),
    )
    await page.goto(`${BASE}/admin?open=system,system.backups`)
    expect((await ready).ok()).toBe(true)
    const panel = await panelRegion(page, 'Backups')
    const status = panel.getByRole('status').filter({ hasText: /backup|drive|restores/i })
    await panel.getByRole('button', { name: 'Back up to USB' }).click()
    await expect(status).toContainText(/Making the backup|Checking the copy/)
    await expect(status).toHaveText('Backup done. You can remove the drive now.')
    await panel.getByRole('button', { name: 'Choose a backup' }).click()
    const choice = panel.getByRole('combobox', { name: 'Backup to check' })
    await expect(choice.locator('option').first()).toContainText('USB drive · weekly · 125 KB')
    await panel.getByRole('button', { name: 'Check a backup' }).click()
    const password = panel.getByLabel('Backup password')
    await expect(password).toHaveAttribute('type', 'password')
    await password.fill('school fixture password')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await panel.getByRole('button', { name: 'Start check' }).click()
    await expect(status).toHaveText('This backup restores correctly')
    await expect(panel.getByRole('heading', { name: 'Recent backup jobs' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
  })
}
