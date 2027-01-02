/**
 * The Guide menu (issue 1448) on the frontend header and on the editor's header, at a desktop and a
 * phone width: its items, a page opening in a new tab, and on a phone the full width and touch-sized
 * rows. Replaying the tour from it is W5 in `welcomeDialog.e2e.spec.ts`; the items for each user type
 * are in `tests/unit/guideMenu.spec.tsx`.
 */
import { expect, test } from '@playwright/test'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture

test.beforeAll(async () => {
  fx = await setupRoleFixture()
})

test.afterAll(async () => {
  await fx?.teardown()
})

for (const [width, height] of [
  [1366, 768],
  [390, 844],
]) {
  test(`at ${width}px, the Guide menu opens on the frontend and in the editor`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height })
    // Classroom Navigator's page is in the menu only where it is switched on.
    const settings = await fx.payload.findGlobal({ slug: 'system-settings', overrideAccess: true })
    const navigator = settings.features?.classroomManager === true
    await loginAs(page, fx, 'siteAdmin')
    for (const [surface, path] of [
      ['frontend', '/'],
      ['editor', `/admin/collections/lesson-bundle-versions/${fx.version.id}`],
    ]) {
      await page.goto(`${BASE}${path}`)
      const nav = page.getByRole('navigation', { name: 'Primary' })
      await nav.getByRole('button', { name: 'Guide', exact: true }).click()
      const menu = nav.locator('.guide-menu__dropdown')
      const rows = menu.locator('.user-menu__item')
      await expect(rows).toHaveText([
        /^Overview/,
        /^Edit a lesson plan/,
        /^Edit a presentation/,
        /^Discuss with colleagues/,
        /^Add teachers/,
        /^Manage colleagues/,
        /^Manage lessons and the school server/,
        // Needs `UPDATE_BROWSER_CONTROL=1` on the app, as `updateLesson3.e2e.spec.ts` does.
        /^Update Content Manager/,
        ...(navigator ? [/^Classroom Navigator/] : []),
        /^Technician guide/,
        ...(surface === 'frontend' ? ['Take the guided tour again'] : []),
      ])
      await test.info().attach(`${surface} ${width}px`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      })

      const box = (await menu.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      if (width <= 640) {
        expect(box.width).toBeCloseTo(
          await page.evaluate(() => document.documentElement.clientWidth),
          0,
        )
        for (const row of await rows.all()) {
          expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        }
      }

      const before = page.url()
      const opened = page.waitForEvent('popup')
      await menu.getByRole('link', { name: 'Overview, opens in a new tab' }).click()
      const guide = await opened
      await expect(guide).toHaveURL(`${BASE}/guide`)
      await guide.close()
      expect(page.url()).toBe(before)

      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
    }
  })
}
