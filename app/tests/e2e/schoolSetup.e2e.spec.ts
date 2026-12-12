import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config'
import { clearLoginTargetBudget } from '../helpers/db'
import { E2E_BASE } from '../helpers/e2e'
import { deleteUserFixture } from '../helpers/fixtures'

for (const width of [360, 1280]) {
  test(`sets up a school from a ${width}px browser`, async ({ page }) => {
    const payload = await getPayload({ config })
    expect(
      await payload.count({ collection: 'users' }),
      'Requires a disposable, empty test database',
    ).toMatchObject({ totalDocs: 0 })
    const original = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
    const email = `school-setup-${width}-${Date.now()}@example.test`
    const password = 'School setup browser password!'
    try {
      await page.setViewportSize({ width, height: 850 })
      await page.goto(`${E2E_BASE}/login`)
      const heading = page.getByRole('heading', { name: 'Set up this school', exact: true })
      await expect(heading).toBeVisible()
      const form = page.getByRole('region', { name: 'Set up this school' }).locator('form')
      const box = (await form.boundingBox())!
      const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth)
      expect(box.width).toBeLessThanOrEqual(520)
      expect(box.x + box.width / 2).toBeCloseTo(viewportWidth / 2, 0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewportWidth)

      await page.getByLabel('School name', { exact: true }).fill('Kisumu School')
      await page.getByLabel('ARES school code', { exact: true }).fill('ares-s0035')
      await expect(form.getByRole('status')).toHaveText('✓ Looks right (ARES-S and 4 numbers)')
      await page.getByLabel('Your name', { exact: true }).fill('Site Administrator')
      await page.getByLabel('Email address', { exact: true }).fill(email)
      await page.getByLabel('Password', { exact: true }).fill(password)
      await page.getByLabel('Password again', { exact: true }).fill(password)
      await page.getByRole('button', { name: 'Set up this school', exact: true }).click()
      await expect(page).toHaveURL(/\/admin\/?$/)
      await expect(page.getByRole('heading', { name: 'Manage', exact: true })).toBeVisible()
    } finally {
      const { docs } = await payload.find({
        collection: 'users',
        where: { email: { equals: email } },
      })
      if (docs[0]) {
        const { schoolName, aresSchoolCode, setupBy, setupAt } = original
        await payload.updateGlobal({
          slug: 'system-settings',
          data: {
            schoolName: schoolName ?? null,
            aresSchoolCode: aresSchoolCode ?? null,
            setupBy: setupBy ?? null,
            setupAt: setupAt ?? null,
          },
        })
        await deleteUserFixture(payload, docs[0].id)
      }
      await clearLoginTargetBudget(payload, email)
    }
  })
}
