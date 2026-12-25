// Full-page pictures of the main pages at desktop and phone width, for a before-and-after on a PR.
import { test } from '@playwright/test'
import { join } from 'node:path'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
test.beforeAll(async () => {
  fx = await setupRoleFixture()
})
test.afterAll(async () => {
  await fx?.teardown()
})

test('screenshots', async ({ page }) => {
  test.setTimeout(300_000)
  const dir = process.env.SHOTS_DIR
  if (!dir) throw new Error('Set SHOTS_DIR to the folder for the pictures')
  await loginAs(page, fx, 'siteAdmin')
  const pages: Record<string, string> = {
    home: '/',
    lesson: `/lessons/${fx.plan.id}`,
    guide: '/guide',
    manage: '/manage',
    setup: '/setup',
    discuss: '/discuss',
    messages: '/messages',
  }
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 })
    for (const [name, path] of Object.entries(pages)) {
      await page.goto(`${BASE}${path}`)
      await page.waitForLoadState('networkidle')
      await page.screenshot({ path: join(dir, `${name}-${width}.png`), fullPage: true })
    }
  }
})
