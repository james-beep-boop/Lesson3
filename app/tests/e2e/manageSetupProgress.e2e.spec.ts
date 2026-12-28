import { expect, test } from '@playwright/test'

import type { SystemSetting } from '../../src/payload-types'
import { E2E_BASE, loginAs } from '../helpers/e2e'
import { setupRoleFixture } from '../helpers/fixtures'

test('follows both stages from school setup to Manage on a narrow screen', async ({ page }) => {
  test.setTimeout(90_000)
  const fx = await setupRoleFixture()
  const { payload } = fx
  const original = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
  const jobs: number[] = []
  const settings = (data: Partial<SystemSetting>) =>
    payload.updateGlobal({ slug: 'system-settings', data })
  const stage1 = 'Step 1 of 2 — Importing teaching materials'
  const stage2 = 'Step 2 of 2 — Preparing teaching materials'
  const bar = (name: string) => page.getByRole('progressbar', { name, exact: true })
  const materialsBars = page.getByRole('progressbar', { name: /^Step [12] of 2 —/ })
  const setupLink = page.getByRole('link', { name: 'Open school setup' })
  const noOverflow = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)

  try {
    // Hold the two jobs at known points without running a worker or relying on import timing.
    const waitUntil = new Date(Date.now() + 60 * 60_000).toISOString()
    const startedAt = new Date().toISOString()
    const preparingVersion = 2_000_000_001
    const importJob = await payload.create({
      collection: 'payload-jobs',
      data: { taskSlug: 'setupTeachingMaterials', waitUntil },
    })
    jobs.push(importJob.id)
    const prepJob = await payload.create({
      collection: 'payload-jobs',
      data: {
        taskSlug: 'generateVersionArtifact',
        input: { versionId: preparingVersion, kind: 'pdf' },
        waitUntil,
      },
    })
    jobs.push(prepJob.id)
    await settings({
      setupFinishedAt: null,
      setupMaterialsJobId: null,
      setupMaterialsSkipped: false,
      setupPreparation: null,
    })
    await page.route(`${E2E_BASE}/api/setup`, async (route) => {
      const request = route.request()
      if (request.method() !== 'POST' || request.postDataJSON().action !== 'use')
        return route.continue()
      await settings({ setupMaterialsJobId: importJob.id })
      await route.fulfill({ status: 202, json: {} })
    })
    await page.setViewportSize({ width: 360, height: 850 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${E2E_BASE}/manage`)
    await expect(setupLink).toHaveCount(0)
    await page.getByRole('link', { name: 'Set up school', exact: true }).click()
    await page.getByRole('button', { name: 'See what this school will get' }).click()
    await page.getByRole('button', { name: 'Use these' }).click()
    await expect(bar(stage1)).toBeVisible()
    expect(await bar(stage1).getAttribute('value')).toBeNull()
    await noOverflow()

    await page.goBack()
    await expect(page).toHaveURL(/\/manage$/)
    await expect(bar(stage1)).toBeVisible()
    await setupLink.click()
    await expect(page).toHaveURL(/\/setup$/)
    await page.getByRole('button', { name: 'Skip teachers' }).click()
    await page.getByRole('button', { name: 'Finish setup' }).click()
    await page.getByRole('link', { name: 'Go to Manage' }).click()
    await expect(page).toHaveURL(/\/manage(?:\?|$)/)
    await expect(bar(stage1)).toBeVisible()
    await expect(materialsBars).toHaveCount(1)
    await expect(setupLink).toHaveAttribute('href', '/setup')
    await noOverflow()
    await page.reload()
    await expect(bar(stage1)).toBeVisible()
    await setupLink.click()
    await expect(page).toHaveURL(/\/setup$/)
    await expect(bar(stage1)).toBeVisible()
    await page.goBack()
    await expect(bar(stage1)).toBeVisible()

    await settings({
      setupPreparation: { plans: [preparingVersion], decks: [], startedAt, jobIds: [prepJob.id] },
    })
    await expect(bar(stage2)).toHaveAttribute('value', '0')
    await expect(bar(stage2)).toHaveAttribute('max', '1')
    await expect(page.getByText('0 of 1 item prepared (0%).')).toBeVisible()
    await expect(materialsBars).toHaveCount(1)
    await noOverflow()

    await payload.update({
      collection: 'payload-jobs',
      id: prepJob.id,
      data: { completedAt: new Date().toISOString() },
    })
    await expect(materialsBars).toHaveCount(0)
    await expect(page.getByText(/1 item could not be prepared ahead/)).toBeVisible()
    const laterExport = await payload.create({
      collection: 'payload-jobs',
      data: {
        taskSlug: 'generateVersionArtifact',
        input: { versionId: preparingVersion, kind: 'pdf' },
        waitUntil,
      },
    })
    jobs.push(laterExport.id)
    await page.reload()
    await expect(page.getByText(/1 item could not be prepared ahead/)).toBeVisible()
    await page.getByRole('button', { name: 'Dismiss warning on this browser' }).click()
    await expect(setupLink).toHaveCount(0)
  } finally {
    await settings({
      setupFinishedAt: original.setupFinishedAt ?? null,
      setupMaterialsJobId: original.setupMaterialsJobId ?? null,
      setupMaterialsSkipped: original.setupMaterialsSkipped ?? false,
      setupPreparation: original.setupPreparation ?? null,
    })
    for (const id of jobs) await payload.delete({ collection: 'payload-jobs', id })
    await fx.teardown()
  }
})
