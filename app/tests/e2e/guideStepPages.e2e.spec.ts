/**
 * The step-by-step Guide pages (issue 1449) as teachers meet them: reached from the Guide menu, with
 * every picture in place and no wider than the text, on a laptop and on a phone.
 *
 * ⚑ The file's name keeps it beside `guidePictures.e2e.spec.ts`, so CI runs both in one shard. A missing
 * picture fails here too, and agentd saves the files of the shard that failed: they must hold the picture.
 */
import { expect, test } from '@playwright/test'

import { STEP_GUIDES } from '../../src/components/Guide/steps'
import { pictureFiles, stepGuidePath } from '../../src/components/Guide/steps/stepGuide'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

/**
 * The pages whose steps everyone can do, so they never tell a Teacher how to ask for editing access.
 * Every other page must. Add a page here only when its route passes `canEdit` for everyone.
 */
const FOR_EVERYONE = new Set(['discuss', 'classroom-navigator'])

let fx: RoleFixture
test.beforeAll(async () => {
  fx = await setupRoleFixture()
})
test.afterAll(async () => {
  await fx?.teardown()
})

for (const step of STEP_GUIDES) {
  test(`${step.title}: a signed-out visitor is sent to sign in`, async ({ page }) => {
    await page.goto(`${BASE}${stepGuidePath(step)}`)
    await expect(page).toHaveURL(new RegExp(`/login\\?next=%2Fguide%2F${step.slug}$`))
  })

  test(`${step.title}: a Teacher with editing access gets no line about asking for it`, async ({
    page,
  }) => {
    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}${stepGuidePath(step)}`)
    await expect(page.locator('.guide-step h2')).toHaveCount(step.steps.length)
    await expect(page.getByText('You need editing access')).toHaveCount(0)
  })
}

for (const [width, height] of [
  [1366, 768],
  [390, 844],
]) {
  test.describe(`at ${width}px`, () => {
    // For the context, not the page: the Guide menu opens the step page in a new tab.
    test.use({ viewport: { width, height } })

    for (const step of STEP_GUIDES) {
      test(`${step.title} opens from the Guide menu with its pictures`, async ({ page }) => {
        await loginAs(page, fx, 'teacher')
        await page.getByRole('button', { name: 'Guide', exact: true }).click()
        const opened = page.waitForEvent('popup')
        await page.getByRole('link', { name: `${step.title}, opens in a new tab` }).click()
        const guide = await opened
        await expect(guide).toHaveURL(`${BASE}${stepGuidePath(step)}`)
        await expect(guide.getByRole('heading', { level: 1, name: step.title })).toBeVisible()
        await expect(guide.locator('.guide-step h2')).toHaveCount(step.steps.length)

        const column = (await guide.locator('.guide').boundingBox())!
        const pictures = guide.locator('.guide-step__picture img')
        await expect(pictures).toHaveCount(pictureFiles(step).length)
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
        await test.info().attach(`${step.slug}-${width}px`, {
          body: await guide.screenshot({ fullPage: true }),
          contentType: 'image/png',
        })

        const ask = guide.getByRole('link', { name: 'See how to ask for editing access' })
        if (FOR_EVERYONE.has(step.slug)) {
          // Everyone can do these steps, so there is nothing to ask for.
          await expect(ask).toHaveCount(0)
          return
        }
        await ask.click()
        await expect(guide.getByRole('button', { name: 'Ask for editing access' })).toHaveAttribute(
          'aria-expanded',
          'true',
        )
      })
    }
  })
}
