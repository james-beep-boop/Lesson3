/**
 * The App's friendly "not found" page (issue 631), driven through the real server.
 *
 * Every way a reader reaches a missing page is a member of one class, so several are tested: an
 * unknown URL, an unknown URL under a real route, a deleted lesson plan, an unknown plan id on the
 * lesson and compare pages, and an unknown discussion. Each must be a real 404 FROM THE SERVER (not a
 * 200 page that merely looks like one) and show the App's own page inside the site header.
 *
 * ⚑ The 404 status on the lesson and compare pages depends on `lessons/[id]/layout.tsx` checking the
 * plan OUTSIDE their `loading.tsx` boundaries. Inside one, Next has already sent status 200.
 *
 * Runs like the other e2e specs — see `manage.e2e.spec.ts`'s header.
 */
import { test, expect, type Page } from '@playwright/test'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

const HEADING = "We can't find that page."
const EXPLANATION = 'The link may be wrong, or the lesson plan may have been removed.'
/** Far above any id a test database reaches. */
const UNKNOWN_ID = 2_000_000_000

let fx: RoleFixture
let deletedPlanId: number

/** The friendly page, with the button a signed-in reader gets. */
async function expectFriendlyNotFound(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: HEADING })).toBeVisible()
  await expect(page.getByText(EXPLANATION)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to lesson plans' })).toHaveAttribute(
    'href',
    '/',
  )
  // Inside the normal site header, not Next's bare page.
  await expect(page.locator('header.app-header')).toBeVisible()
}

test.describe('Not-found page', () => {
  test.beforeAll(async () => {
    fx = await setupRoleFixture()
    // A plan that existed and was deleted: the realistic way a lesson link goes stale.
    const doomed = await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Deleted plan`, subjectGrade: fx.subjectGrade.id },
      overrideAccess: true,
    })
    deletedPlanId = doomed.id
    await fx.payload.delete({ collection: 'lesson-plans', id: doomed.id, overrideAccess: true })
  })

  test.afterAll(async () => {
    await fx?.teardown()
  })

  const missingPaths = () => [
    '/no-such-page',
    `/lessons/${fx.plan.id}/no-such-page`,
    `/lessons/${deletedPlanId}`,
    `/lessons/${UNKNOWN_ID}`,
    `/lessons/${UNKNOWN_ID}/compare`,
    '/discuss/not-a-topic',
  ]

  test('every missing page is a 404 with the friendly page', async ({ page }) => {
    await loginAs(page, fx, 'teacher')
    for (const path of missingPaths()) {
      const response = await page.goto(`${BASE}${path}`)
      expect(response?.status(), `${path} must be a 404`).toBe(404)
      await expectFriendlyNotFound(page)
    }
  })

  test('signed out: the same words with Sign in, and no lesson page gives anything away', async ({
    page,
  }) => {
    const response = await page.goto(`${BASE}/no-such-page`)
    expect(response?.status()).toBe(404)
    await expect(page.getByRole('heading', { level: 1, name: HEADING })).toBeVisible()
    await expect(page.getByText(EXPLANATION)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login')
    await expect(page.getByRole('link', { name: 'Back to lesson plans' })).toHaveCount(0)

    // A real plan and a deleted one look the same to a signed-out visitor: both go to sign-in.
    for (const id of [fx.plan.id, deletedPlanId]) {
      await page.goto(`${BASE}/lessons/${id}`)
      await expect(page).toHaveURL(`${BASE}/login`)
    }
  })

  for (const width of [390, 1280]) {
    test(`fits a ${width}px screen`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await loginAs(page, fx, 'teacher')
      await page.goto(`${BASE}/lessons/${UNKNOWN_ID}`)
      await expectFriendlyNotFound(page)
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow, 'no sideways scrolling').toBeLessThanOrEqual(0)
    })
  }
})
