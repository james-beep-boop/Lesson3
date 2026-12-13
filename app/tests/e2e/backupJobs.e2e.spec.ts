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
    const choice = panel.getByRole('combobox', { name: 'Backup', exact: true })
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

  test(`restore and undo from Manage at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await loginAs(page, fx, 'siteAdmin')
    const id = '0123456789abcdef'.repeat(2)
    let request: Record<string, unknown> | undefined
    let restarting = false
    let state: 'provisional' | 'undone' | undefined
    await page.route('**/api/backup-control/recent', async (route) => {
      if (restarting) {
        await route.fulfill({ status: 503 })
        return
      }
      await route.fulfill({
        json: {
          jobs: [],
          restore: {
            journal: state && {
              id,
              state,
              backupDate: '2026-12-12',
              undoUntil: new Date(Date.now() + 30 * 86400_000).toISOString(),
              canUndo: state === 'provisional',
            },
          },
        },
      })
    })
    await page.route('**/api/backup-control/run', async (route) => {
      const body = route.request().postDataJSON()
      if (!['restore', 'undo'].includes(body.job)) return route.fallback()
      request = body
      restarting = true
      await route.fulfill({ status: 202, json: { id } })
    })

    await page.goto(`${BASE}/admin?open=system,system.backups`)
    const panel = await panelRegion(page, 'Backups')
    const fits = async () =>
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    const restart = panel.getByText('The program is restarting. This page reloads by itself')
    await panel.getByRole('button', { name: 'Choose a backup' }).click()
    await panel.getByRole('button', { name: 'Restore this backup' }).click()
    await expect(panel.getByText(/Work saved after .* will be lost/)).toBeVisible()
    await expect(panel.getByText('USB drive · 12 Dec 2026, 06:00 UTC')).toBeVisible()
    await fits()
    const password = panel.getByLabel('Backup password')
    const date = panel.getByLabel(/Type the backup date/)
    await expect(password).toHaveAttribute('type', 'password')
    await password.fill('school fixture password')
    await date.fill('2026-12-11')
    await panel.getByRole('button', { name: 'Start restore' }).click()
    await expect(panel.getByText('The date did not match. No data was changed.')).toBeVisible()
    expect(request).toBeUndefined()
    await password.fill('school fixture password')
    await date.fill('2026-12-12')
    await panel.getByRole('button', { name: 'Start restore' }).click()
    await expect(restart).toBeVisible()
    expect(request).toMatchObject({ job: 'restore', typed: '2026-12-12' })
    state = 'provisional'
    restarting = false
    await expect(panel.getByText('The backup was restored.')).toBeVisible()
    await expect(panel.getByText(/Undo available until/)).toBeVisible()
    await expect(panel.getByRole('button', { name: /Confirm|Delete old data/ })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Undo restore', exact: true }).click()
    await expect(panel.getByText('Anything saved since the restore will be lost.')).toBeVisible()
    await fits()
    await panel.getByLabel('Type undo').fill('undo')
    await panel.getByRole('button', { name: 'Undo restore', exact: true }).click()
    await expect(restart).toBeVisible()
    expect(request).toEqual({ job: 'undo', journal: id, typed: 'undo' })
    state = 'undone'
    restarting = false
    await expect(
      panel.getByText('The restore was undone. The data from before the restore is back.'),
    ).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Undo restore', exact: true })).toHaveCount(0)
    await fits()
  })
}
