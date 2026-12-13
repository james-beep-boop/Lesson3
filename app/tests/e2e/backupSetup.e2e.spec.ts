import { test, expect, type Page } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { panelRegion } from '../helpers/manageUi'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

// The whole browser backup setup (#829) against the stubbed host socket
// (tests/fixtures/backup-job-socket.mjs), including the printable recovery sheet.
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

const noSideScroll = async (page: Page, width: number) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

for (const width of [360, 1280]) {
  test(`set up backups from Manage at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/admin?open=system,system.backups`)
    const panel = await panelRegion(page, 'Backups')
    await panel.getByRole('button', { name: 'Set up backups' }).click()

    const usb = panel.getByRole('radio', { name: /USB drive SCHOOLUSB · 31\.5 GB free/ })
    await expect(usb).toBeChecked()
    await expect(panel.getByRole('radio', { name: 'No USB drive yet: disk only' })).toBeVisible()
    await noSideScroll(page, width)
    await panel.getByRole('button', { name: 'Continue' }).click()

    const shown = panel.getByTestId('suggested-password')
    await expect(shown).toHaveText('cactus-hazard-tumble-ninth')
    await expect(panel.getByText('Write this on paper.')).toBeVisible()
    await noSideScroll(page, width)
    await panel.getByRole('button', { name: 'I have written it down' }).click()
    await expect(shown).toBeHidden()

    const typed = panel.getByLabel('Type the backup password from your paper')
    await typed.fill('cactus-hazard-tumble-nine')
    await panel.getByRole('button', { name: 'Set up backups' }).click()
    await expect(panel.getByText(/does not match the password shown before/)).toBeVisible()
    await typed.fill('cactus-hazard-tumble-ninth')
    await panel.getByRole('button', { name: 'Set up backups' }).click()
    await expect(
      panel.getByText(
        /Starting backup setup|Making the school recovery key|Making the first backup/,
      ),
    ).toBeVisible()

    const dialog = page.getByRole('dialog', { name: 'Recovery sheet' })
    const sheet = dialog.getByRole('region', { name: 'Recovery sheet' })
    await expect(sheet).toContainText('cactus-hazard-tumble-ninth')
    await expect(sheet).toContainText('/media/school/SCHOOLUSB/lesson3-backups')
    await expect(sheet).toContainText('/var/lib/lesson3-backups')
    await expect(sheet.getByRole('listitem')).toHaveCount(3)
    await noSideScroll(page, width)

    // Closing before printing asks first; saying no keeps the sheet.
    page.once('dialog', (confirm) => void confirm.dismiss())
    await dialog.getByRole('button', { name: 'Close sheet' }).click()
    await expect(sheet).toBeVisible()

    // On paper only the sheet appears.
    await page.emulateMedia({ media: 'print' })
    await expect(sheet).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Print recovery sheet' })).toBeHidden()
    await expect(page.getByRole('heading', { name: 'Recent backup jobs' })).toBeHidden()
    await page.emulateMedia({ media: 'screen' })

    await page.evaluate(() => {
      window.print = () => {}
    })
    await dialog.getByRole('button', { name: 'Print recovery sheet' }).click()
    await dialog.getByRole('button', { name: 'Close sheet' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByText('cactus-hazard-tumble-ninth')).toHaveCount(0)

    await expect(panel.getByText('Backups are set up.', { exact: true })).toBeVisible()
    const time = panel.getByLabel('Backup time')
    await expect(time).toHaveValue('02:00')
    await time.fill('06:30')
    await panel.getByRole('button', { name: 'Save backup time' }).click()
    await expect(panel.getByText('Backup time saved.')).toBeVisible()
    await noSideScroll(page, width)
  })
}
