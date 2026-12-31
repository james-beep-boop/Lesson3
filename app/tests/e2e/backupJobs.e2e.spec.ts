import { test, expect } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { panelRegion } from '../helpers/manageUi'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import type { BackupRecentResponse, RestoreJobRequest } from '../../src/lib/backupJobProtocol'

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

test.beforeEach(async ({ page }) => {
  // Supported browsers such as Safari 16.4 do not provide this static method.
  await page.addInitScript(() => Reflect.deleteProperty(AbortSignal, 'any'))
})

for (const width of [360, 1280]) {
  test(`backup and check from Manage at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await loginAs(page, fx, 'siteAdmin')
    const ready = page.waitForResponse((response) =>
      response.url().endsWith('/api/backup-control/recent'),
    )
    await page.goto(`${BASE}/manage?open=system,system.backups`)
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
    test.setTimeout(60_000)
    // Idle journal polls start five seconds apart. Allow time for the response and render too.
    const expectJournal = expect.configure({ timeout: 12_000 })
    await page.setViewportSize({ width, height: 900 })
    await loginAs(page, fx, 'siteAdmin')
    const id = '0123456789abcdef'.repeat(2)
    let request: RestoreJobRequest | undefined
    let restarting = false
    let running = false
    let state: 'staging' | 'starting' | 'provisional' | 'undo-swapped' | 'undone' | undefined
    let journalId: string | null = id
    await page.route('**/api/backup-control/recent', async (route) => {
      if (restarting) {
        await route.fulfill({ status: 503 })
        return
      }
      await route.fulfill({
        json: {
          jobs: [],
          teachingMaterialsBusy: false,
          restore: {
            running,
            journal: state
              ? {
                  id: journalId,
                  state,
                  backupDate: '2026-12-13',
                  undoUntil: new Date(Date.now() + 30 * 86400_000).toISOString(),
                  canUndo: state === 'provisional',
                }
              : null,
            receipt:
              state && request
                ? {
                    id,
                    job: request.job,
                    target: request.job === 'restore' ? request.id : request.journal,
                    actorId: fx.users.siteAdmin.id,
                    actor: 'School administrator',
                    at: new Date().toISOString(),
                    result: running || state === 'staging' ? 'incomplete' : 'restore-finished',
                  }
                : null,
          },
        } satisfies BackupRecentResponse,
      })
    })
    await page.route('**/api/backup-control/run', async (route) => {
      const body = route.request().postDataJSON()
      if (!['restore', 'undo'].includes(body.job)) return route.fallback()
      request = body
      restarting = true
      await route.fulfill({ status: 202, json: { id } })
    })

    await page.goto(`${BASE}/manage?open=system,system.backups`)
    const panel = await panelRegion(page, 'Backups')
    const fits = async () =>
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    const restart = panel.getByText('The program is restarting. This page reloads by itself')
    const finish = panel.getByRole('button', { name: 'Finish the restore' })
    const incomplete = panel.getByText('No job result was recorded. Check the restore state.', {
      exact: false,
    })
    async function expectRunning() {
      restarting = false
      running = true
      await expect(restart).toHaveCount(0)
      await expect(panel.getByText('Working on the restore…')).toBeVisible()
      await expect(panel.getByText('In progress', { exact: false })).toBeVisible()
      await expect(finish).toHaveCount(0)
      await expect(incomplete).toHaveCount(0)
    }
    await panel.getByRole('button', { name: 'Choose a backup' }).click()
    const picker = panel.getByRole('combobox', { name: 'Backup', exact: true })
    await picker.selectOption({ label: '13 Dec 2026, 01:29 · SCHOOL BACKUP · weekly · 100 KB' })
    await panel.getByRole('button', { name: 'Restore this backup' }).click()
    await expect(panel.getByText(/Work saved after .* will be lost/)).toBeVisible()
    await expect(panel.getByText('SCHOOL BACKUP · 13 Dec 2026, 01:29 (Kenya time)')).toBeVisible()
    await expect(
      panel.getByText(/This backup comes from another server.*including its accounts/),
    ).toBeVisible()
    await fits()
    const password = panel.getByLabel('Backup password')
    const date = panel.getByLabel('Type the backup date (2026-12-13)')
    await expect(password).toHaveAttribute('type', 'password')
    await password.fill('school fixture password')
    await date.fill('2026-12-12')
    await panel.getByRole('button', { name: 'Start restore' }).click()
    await expect(panel.getByText('The date did not match. No data was changed.')).toBeVisible()
    expect(request).toBeUndefined()
    await password.fill('school fixture password')
    await date.fill('2026-12-13')
    await panel.getByRole('button', { name: 'Start restore' }).click()
    await expect(restart).toBeVisible()
    expect(request).toMatchObject({
      job: 'restore',
      id: 'usb-5c0f3a9e1b7d2c46/weekly/lesson3-20261212T222900Z-weekly.dump.age',
      typed: '2026-12-13',
    })
    state = 'starting'
    await expectRunning()
    state = 'provisional'
    running = false
    await expect(panel.getByText('The backup was restored.')).toBeVisible()
    await expect(panel.getByText(/Undo available until/)).toBeVisible()
    await expect(panel.getByRole('button', { name: /Confirm|Delete old data/ })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Choose a backup' }).click()
    await panel.getByRole('button', { name: 'Restore this backup' }).click()
    await expect(
      panel.getByText('After this restore, you can only undo the latest restore.'),
    ).toBeVisible()
    await panel.getByRole('button', { name: 'Cancel' }).click()
    await panel.getByRole('button', { name: 'Undo restore', exact: true }).click()
    await expect(panel.getByText('Anything saved since the restore will be lost.')).toBeVisible()
    // An undo confirmation already open in another tab must not switch to a newer restore.
    const supersedingId = 'f'.repeat(32)
    journalId = supersedingId
    await expectJournal(panel.getByLabel('Type undo')).toHaveCount(0)
    expect(request).toMatchObject({ job: 'restore' })
    await panel.getByRole('button', { name: 'Undo restore', exact: true }).click()
    await fits()
    await panel.getByLabel('Type undo').fill('undo')
    await panel.getByRole('button', { name: 'Undo restore', exact: true }).click()
    await expect(restart).toBeVisible()
    expect(request).toEqual({ job: 'undo', journal: supersedingId, typed: 'undo' })
    state = 'undo-swapped'
    await expectRunning()
    state = 'undone'
    running = false
    await expect(
      panel.getByText('The restore was undone. The data from before the restore is back.'),
    ).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Undo restore', exact: true })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Choose a backup' }).click()
    const restore = panel.getByRole('button', { name: 'Restore this backup' })
    await expect(restore).toBeEnabled()
    await fits()
    state = 'staging'
    await expectJournal(finish).toBeEnabled()
    await expect(restore).toBeDisabled()
    journalId = null
    await expectJournal(
      panel.getByText('Ask your technician to close this restore before starting another one.'),
    ).toBeVisible()
    await expect(finish).toHaveCount(0)
    await expect(restore).toBeDisabled()
  })
}
