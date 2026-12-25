/**
 * The App's friendly "not found" page and loading placeholder (issue 631), driven through the real
 * server.
 *
 * Every way a reader reaches a missing page is a member of one class, so several are tested: an
 * unknown URL, an unknown URL under a real route, a deleted lesson plan, an unknown plan id, a plan
 * with no Official version, a comparison of a plan with one version, and an unknown discussion. Each
 * must be a real 404 FROM THE SERVER (not a 200 page that merely looks like one) and show the App's
 * own page inside the site header.
 *
 * ⚑ The 404s hold because no reader page sits inside a `loading.tsx` boundary: inside one, Next has
 * already sent status 200 when the page calls `notFound()`. The placeholder comes from
 * `components/AppMain.tsx` in the browser instead, which the last test drives.
 *
 * Signed out, a page about one private item is the same 404 whether the item exists or not, so a link
 * never tells a signed-out visitor which lesson plans exist.
 *
 * Runs like the other e2e specs — see `manage.e2e.spec.ts`'s header.
 */
import { test, expect, type Page } from '@playwright/test'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

const HEADING = "We can't find that page."
/** The page's words name a lesson plan only at a lesson plan's own address or its Compare page. */
const explanation = (path: string) =>
  `The link may be wrong, or the ${
    /^\/lessons\/\d+(\/compare)?$/.test(path) ? 'lesson plan' : 'page'
  } may have been removed.`
/** Far above any id a test database reaches. */
const UNKNOWN_ID = 2_000_000_000

let fx: RoleFixture
let deletedPlanId: number
let noOfficialPlanId: number

/** The friendly page's words, the same for everyone. */
async function expectNotFoundWords(page: Page, path: string) {
  await expect(page.getByRole('heading', { level: 1, name: HEADING })).toBeVisible()
  await expect(page.getByText(explanation(path))).toBeVisible()
}

/** The friendly page, with the button a signed-in reader gets, inside the normal site header. */
async function expectFriendlyNotFound(page: Page, path: string) {
  await expectNotFoundWords(page, path)
  await expect(page.getByRole('link', { name: 'Back to lesson plans' })).toHaveAttribute(
    'href',
    '/',
  )
  await expect(page.locator('header.app-header')).toBeVisible()
}

const createPlan = (title: string) =>
  fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}${title}`, subjectGrade: fx.subjectGrade.id },
    overrideAccess: true,
  })

test.describe('Not-found page', () => {
  test.beforeAll(async () => {
    fx = await setupRoleFixture()
    // A plan that existed and was deleted: the realistic way a lesson link goes stale.
    const doomed = await createPlan('Deleted plan')
    deletedPlanId = doomed.id
    await fx.payload.delete({ collection: 'lesson-plans', id: doomed.id, overrideAccess: true })
    // A plan with nothing to open: no versions, so no Official version.
    noOfficialPlanId = (await createPlan('Plan without versions')).id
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
    `/lessons/${noOfficialPlanId}`,
    // The fixture plan has exactly one version: nothing to compare.
    `/lessons/${fx.plan.id}/compare`,
    '/discuss/not-a-topic',
  ]

  test('every missing page is a 404 with the friendly page', async ({ page }) => {
    await loginAs(page, fx, 'teacher')
    for (const path of missingPaths()) {
      const response = await page.goto(`${BASE}${path}`)
      expect(response?.status(), `${path} must be a 404`).toBe(404)
      await expectFriendlyNotFound(page, path)
    }
  })

  test('signed out: the same words with Sign in, whether or not the lesson plan exists', async ({
    page,
  }) => {
    for (const path of [
      '/no-such-page',
      `/lessons/${fx.plan.id}`,
      `/lessons/${deletedPlanId}`,
      `/lessons/${fx.plan.id}/compare`,
      `/lessons/${UNKNOWN_ID}/compare`,
      '/discuss/1',
    ]) {
      const response = await page.goto(`${BASE}${path}`)
      expect(response?.status(), `${path} must be a 404 when signed out`).toBe(404)
      await expectNotFoundWords(page, path)
      await expect(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login')
      await expect(page.getByRole('link', { name: 'Back to lesson plans' })).toHaveCount(0)
      // Nothing about the real plan reaches the page.
      await expect(page.getByText(MARK)).toHaveCount(0)
    }
  })

  for (const width of [390, 1280]) {
    test(`fits a ${width}px screen`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await loginAs(page, fx, 'teacher')
      await page.goto(`${BASE}/lessons/${UNKNOWN_ID}`)
      await expectFriendlyNotFound(page, `/lessons/${UNKNOWN_ID}`)
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow, 'no sideways scrolling').toBeLessThanOrEqual(0)
    })
  }

  test('a slow navigation to the lesson plans shows the loading placeholder first', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/no-such-page`)
    // Hold the catalogue's server response back, as a slow school server would.
    await page.route(
      (url) => url.pathname === '/' && url.searchParams.has('_rsc'),
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 2000))
        await route.continue()
      },
    )
    await page.getByRole('link', { name: 'Back to lesson plans' }).click()

    const placeholder = page.getByRole('status').filter({ hasText: 'Loading…' })
    await expect(placeholder).toBeVisible()
    await expect(page.getByRole('heading', { level: 1, name: HEADING })).toBeHidden()
    await expect(page).toHaveURL(`${BASE}/`)
    await expect(placeholder).toHaveCount(0)
  })
})
