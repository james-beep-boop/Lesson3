import { expect, test } from '@playwright/test'

import { SCHOOL_CODE, SCHOOL_NAME, flagCopiedSchool } from '../helpers/copiedSchool'
import { E2E_BASE } from '../helpers/e2e'
import { setupRoleFixture } from '../helpers/fixtures'

for (const width of [360, 1280]) {
  test(`resolves a copied school from a ${width}px browser`, async ({ page }) => {
    const fx = await setupRoleFixture()
    const copy = await flagCopiedSchool(fx.payload, fx.users.siteAdmin.id)
    try {
      await page.setViewportSize({ width, height: 850 })
      await page.goto(`${E2E_BASE}/admin`)
      await expect(page).toHaveURL(/\/copied-server$/)
      await expect(
        page.getByRole('heading', { name: 'This server was set up before' }),
      ).toBeVisible()
      await expect(page.getByText(`Set up as ${SCHOOL_NAME} · ${SCHOOL_CODE}`)).toBeVisible()
      await expect(
        page.getByText(`Set up on 12 Dec 2026 by ${fx.users.siteAdmin.name}`),
      ).toBeVisible()
      await expect(
        page.getByText(/Holds \d+ teachers · \d+ saved versions · \d+ discussions/),
      ).toBeVisible()
      const viewport = await page.evaluate(() => document.documentElement.clientWidth)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport)

      await page.getByRole('button', { name: 'Start fresh', exact: true }).click()
      await page.getByLabel('Type the school code shown above').fill('ARES-S9999')
      await page.getByRole('button', { name: 'Back up and start fresh' }).click()
      await expect(page.locator('p.form-error[role="alert"]')).toHaveText(
        'Type the ARES school code shown on this page.',
      )

      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport)
      await page.getByLabel('Email', { exact: true }).fill(fx.users.siteAdmin.email)
      await page.getByLabel('Password', { exact: true }).fill(fx.password)
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      const keep = page.getByRole('button', { name: 'Keep everything', exact: true })
      await expect(keep).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport)
      await keep.click()
      await expect(page).toHaveURL(`${E2E_BASE}/`)
      const welcome = page.getByRole('dialog', { name: /^Welcome to Maandalio, / })
      await expect(welcome).toHaveCSS('max-width', width === 1280 ? '704px' : '480px')
    } finally {
      await copy.restore()
      await fx.teardown()
    }
  })
}
