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
      await page.goto(`${E2E_BASE}/manage`)
      await expect(page).toHaveURL(/\/copied-server$/)
      await expect(
        page.getByRole('heading', { name: 'This server was set up before' }),
      ).toBeVisible()
      // The icon file loads although every other address leads to this page.
      await expect
        .poll(() =>
          page.locator('.brand__icon').evaluate((el) => (el as HTMLImageElement).naturalHeight),
        )
        .toBeGreaterThan(0)
      await expect(page.getByText(`Set up as ${SCHOOL_NAME}`)).toBeVisible()
      await expect(
        page.getByText(`Set up on 12 Dec 2026 by ${fx.users.siteAdmin.name}`),
      ).toBeVisible()
      await expect(
        page.getByText(/Holds \d+ teachers · \d+ saved versions · \d+ discussions/),
      ).toBeVisible()
      const viewport = await page.evaluate(() => document.documentElement.clientWidth)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport)

      await page.getByRole('button', { name: 'Start fresh', exact: true }).click()
      await expect(page.getByText(SCHOOL_CODE)).toHaveCount(0)
      const code = page.getByLabel("Type this school's ARES school code", { exact: false })
      await code.fill('ARES-S9999')
      await page.getByRole('button', { name: 'Back up and start fresh' }).click()
      await expect(page.locator('p.inline-error[role="alert"]')).toHaveText(
        "That is not this school's ARES school code.",
      )

      // The wire suite exercises the destructive reset. Capture the browser's submission here
      // so this test can still verify Keep everything against the same school.
      await page.route('**/api/copied-server/start-fresh', (route) =>
        route.fulfill({ status: 503 }),
      )
      await code.fill(SCHOOL_CODE)
      const submission = page.waitForRequest('**/api/copied-server/start-fresh')
      await page.getByRole('button', { name: 'Back up and start fresh' }).click()
      expect((await submission).postDataJSON()).toEqual({
        schoolCode: SCHOOL_CODE,
        decision: copy.school.decision,
      })
      await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled()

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
      const welcome = page.getByRole('dialog', { name: /^Welcome to Content Manager, / })
      // The administrator's checklist comes first; the tour follows once it is put off.
      await welcome.getByRole('button', { name: 'Remind me next time' }).click()
      await expect(welcome).toHaveAccessibleName(/· Step 1 of \d+$/)
      await expect(welcome).toHaveCSS('max-width', width === 1280 ? '704px' : '480px')
    } finally {
      await copy.restore()
      await fx.teardown()
    }
  })
}
