/**
 * "This version is no longer available" (operator decision 2026-10-09,
 * `docs/archive/DESIGN-discussions-2026-10-09.md` §16.1; resolver: `src/lib/requestedVersion.ts`).
 *
 * A URL naming a version that does not resolve — deleted, malformed, another plan's — used to show a
 * DIFFERENT revision: the lesson page fell back to Official, the compare page to its default pair. It
 * now says so and renders no content. These specs drive the real pages, because the regression this
 * guards against is silent: a fallback renders a perfectly good-looking lesson.
 *
 * ⚑ THE LOAD-BEARING ASSERTIONS are the NEGATIVE ones — no `.doc-disclosure` (the lesson page's
 * document blocks since 2026-11-10), no `.doc-section` and no `.compare-grid` on a notice page. The notice text alone would pass against a page that printed it above the substituted
 * content.
 *
 * Runs exactly like `catalogue.e2e.spec.ts` — see `manage.e2e.spec.ts`'s header.
 */
import { test, expect } from '@playwright/test'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

const LESSON_NOTICE = 'This version is no longer available.'
const COMPARE_NOTICE = 'A version in this comparison is no longer available.'

let fx: RoleFixture
/** A version that existed and was then deleted — the realistic way a link goes stale. */
let deletedId: number

/** A further version of the fixture plan, deliberately NOT the Official pointer. */
const createVersion = (semver: string) =>
  fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver,
      title: `${MARK}Plan v${semver}`,
      ...minimalBundleContent(),
    } as never,
    overrideAccess: true,
  })

test.describe('Missing-version notice', () => {
  test.beforeAll(async () => {
    fx = await setupRoleFixture()
    const doomed = await createVersion('1.0.1')
    deletedId = doomed.id
    await fx.payload.delete({
      collection: 'lesson-bundle-versions',
      id: doomed.id,
      overrideAccess: true,
    })
  })

  test.afterAll(async () => {
    await fx?.teardown()
  })

  test('lesson page: a deleted version is stated, with no substituted content', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${deletedId}`)

    await expect(page.getByText(LESSON_NOTICE)).toBeVisible()
    // Not the Official version underneath: no rendered document, no version meta line.
    await expect(page.locator('.doc-section')).toHaveCount(0)
    await expect(page.locator('.doc-disclosure')).toHaveCount(0)
    await expect(page.locator('.lesson-context')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Open the Official version' })).toHaveAttribute(
      'href',
      `/lessons/${fx.plan.id}`,
    )
  })

  test('lesson page: a malformed version id is stated the same way', async ({ page }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}?version=not-an-id`)
    await expect(page.getByText(LESSON_NOTICE)).toBeVisible()
    await expect(page.locator('.doc-section')).toHaveCount(0)
    await expect(page.locator('.doc-disclosure')).toHaveCount(0)
  })

  test('lesson page: no version asked for still opens the Official version', async ({ page }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    await expect(page.getByText(LESSON_NOTICE)).toHaveCount(0)
    await expect(page.locator('.lesson-context')).toHaveCount(0)
    await expect(page.locator('.doc-disclosure').first()).toBeVisible()
  })

  test('lesson page: an existing version is shown as asked', async ({ page }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${fx.version.id}`)
    await expect(page.getByText(LESSON_NOTICE)).toHaveCount(0)
    await expect(page.locator('.doc-disclosure').first()).toBeVisible()
  })

  test('the lesson tab uses the same name as the version’s heading', async ({ page }) => {
    const content = minimalBundleContent()
    const version = await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.3',
        title: `${MARK}Moments And Equilibrium`,
        ...content,
        meta: { ...content.meta, substrand_name: 'Moments of Equilibrium' },
      } as never,
    })
    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    const officialName = fx.version.meta!.substrand_name!
    await expect(page.getByRole('heading', { name: officialName, exact: true })).toBeVisible()
    await expect(page).toHaveTitle(`${officialName} · Content Manager`)

    await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${version.id}`)
    await expect(page.getByRole('heading', { name: 'Moments of Equilibrium' })).toBeVisible()
    await expect(page).toHaveTitle('Moments of Equilibrium · Content Manager')
  })

  test('a working-copy link opens and serves the Official PDF to a Teacher', async ({ page }) => {
    test.setTimeout(180_000)
    const working = await createVersion('1.0.2')
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${working.id}`)
    await expect(page.getByRole('note')).toHaveText(
      'The link you followed was to a working copy of this lesson plan. This is the current version, the one to teach from.',
    )
    await expect(page.locator('.lesson-context')).toHaveCount(0)
    const [response] = await Promise.all([
      page.context().waitForEvent('response', {
        predicate: (response) => new URL(response.url()).pathname.endsWith('/export/doc'),
        timeout: 150_000,
      }),
      page.locator('.export-bar').getByRole('button', { name: 'PDF', exact: true }).click(),
    ])
    expect(new URL(response.url()).pathname).toBe(
      `/api/lesson-bundle-versions/${fx.version.id}/export/doc`,
    )
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toContain('application/pdf')
    await fx.payload.delete({ collection: 'lesson-bundle-versions', id: working.id })
  })

  test('compare page: a deleted side is stated, with no substitute comparison — even with one version left', async ({
    page,
  }) => {
    // The plan now has ONE readable version (the Official). Before this change the page 404'd here;
    // with an explicit, missing `from` it must say why rather than 404 or pick another pair.
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}/compare?from=${deletedId}&to=${fx.version.id}`)

    await expect(page.getByText(COMPARE_NOTICE)).toBeVisible()
    await expect(page.locator('.compare-grid')).toHaveCount(0)
    await expect(page.locator('.compare-summary')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Back to lesson' })).toHaveAttribute(
      'href',
      `/lessons/${fx.plan.id}`,
    )
  })

  test('compare page: existing versions still compare, explicitly and by default', async ({
    page,
  }) => {
    // Runs after the one-version case above, which is why the second version is created here.
    const kept = await createVersion('1.1.0')
    await loginAs(page, fx, 'editor')

    await page.goto(`${BASE}/lessons/${fx.plan.id}/compare?from=${fx.version.id}&to=${kept.id}`)
    await expect(page.getByText(COMPARE_NOTICE)).toHaveCount(0)
    await expect(page.locator('.compare-summary')).toBeVisible()
    await expect(page.locator('.compare-grid').first()).toBeVisible()

    // No ids at all: the default pair, not a notice.
    await page.goto(`${BASE}/lessons/${fx.plan.id}/compare`)
    await expect(page.getByText(COMPARE_NOTICE)).toHaveCount(0)
    await expect(page.locator('.compare-summary')).toBeVisible()
  })
})
