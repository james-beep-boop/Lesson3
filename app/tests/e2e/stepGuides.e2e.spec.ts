/**
 * The step-by-step Guide pages (issue 1449) as teachers meet them: reached from the Guide menu, with
 * every picture in place and no wider than the text, on a laptop and on a phone.
 */
import { expect, test } from '@playwright/test'

import { editLessonPlan } from '../../src/components/Guide/steps/editLessonPlan'
import { pictureFiles, stepGuidePath } from '../../src/components/Guide/steps/stepGuide'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
test.beforeAll(async () => {
  fx = await setupRoleFixture()
})
test.afterAll(async () => {
  await fx?.teardown()
})

const PATH = stepGuidePath(editLessonPlan)

test('a signed-out visitor is sent to sign in', async ({ page }) => {
  await page.goto(`${BASE}${PATH}`)
  await expect(page).toHaveURL(/\/login\?next=%2Fguide%2Fedit-lesson-plan$/)
})

for (const [width, height] of [
  [1366, 768],
  [390, 844],
]) {
  test.describe(`at ${width}px`, () => {
    // For the context, not the page: the Guide menu opens the step page in a new tab.
    test.use({ viewport: { width, height } })

    test('Edit a lesson plan opens from the Guide menu with its pictures', async ({ page }) => {
      await loginAs(page, fx, 'teacher')
      await page.getByRole('button', { name: 'Guide', exact: true }).click()
      const opened = page.waitForEvent('popup')
      await page.getByRole('link', { name: 'Edit a lesson plan, opens in a new tab' }).click()
      const guide = await opened
      await expect(guide).toHaveURL(`${BASE}${PATH}`)
      await expect(
        guide.getByRole('heading', { level: 1, name: editLessonPlan.title }),
      ).toBeVisible()
      await expect(guide.locator('.guide-step h2')).toHaveCount(8)

      const column = (await guide.locator('.guide').boundingBox())!
      const pictures = guide.locator('.guide-step__picture img')
      await expect(pictures).toHaveCount(pictureFiles(editLessonPlan).length)
      for (const picture of await pictures.all()) {
        const src = await picture.getAttribute('src')
        await expect
          .poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth), {
            message: `${src} is missing. Commit the one this run's guidePictures spec made.`,
          })
          .toBeGreaterThan(0)
        expect((await picture.boundingBox())!.width).toBeLessThanOrEqual(column.width)
      }
      expect(
        await guide.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        'sideways scroll',
      ).toBeLessThanOrEqual(0)
      await test.info().attach(`edit-lesson-plan-${width}px`, {
        body: await guide.screenshot({ fullPage: true }),
        contentType: 'image/png',
      })

      await guide.getByRole('link', { name: 'See how to ask for editing access' }).click()
      await expect(guide.getByRole('button', { name: 'Ask for editing access' })).toHaveAttribute(
        'aria-expanded',
        'true',
      )
    })
  })
}

test('a Teacher with editing access gets no line about asking for it', async ({ page }) => {
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}${PATH}`)
  await expect(page.locator('.guide-step h2')).toHaveCount(8)
  await expect(page.getByText('You need editing access')).toHaveCount(0)
})
