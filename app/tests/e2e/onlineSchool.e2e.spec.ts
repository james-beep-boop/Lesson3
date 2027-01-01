/**
 * Offline or Online school (issue 897), in a real browser at a phone and a computer width.
 *
 * Offline: no Donate buttons, no internet update source, the ARES Education and SeaVuria credits
 * are plain text, and an outside link in a lesson says "needs internet". Online: all as before, with
 * no labels. The setup page's "Check online" is covered in `schoolSetup.e2e.spec.ts`, the only
 * place a fresh server shows it.
 */
import { expect, test, type Page } from '@playwright/test'

import type { LessonBundleVersion } from '../../src/payload-types'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import {
  MARK,
  minimalBundleContent,
  setOnlineSchool,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'

const YOUTUBE = 'https://www.youtube.com/watch?v=Xx7l0tqk1VU'
const ARES_LOCAL = 'http://ares.local/modules/plant.pdf'

let fx: RoleFixture
let planId: number
let originalOnline: boolean

const setOnline = (onlineSchool: boolean) => setOnlineSchool(fx.payload, onlineSchool)

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  originalOnline = await setOnline(true)
  // A plan whose first phase links to YouTube (outside) and to ares.local (inside).
  const content = minimalBundleContent()
  content.lessons[0]!.framework[0]!.learnerExperience = `Watch the plant video (${YOUTUBE}).\n- Read the plant module (${ARES_LOCAL}).`
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Offline links plan`, subjectGrade: fx.subjectGrade.id },
    overrideAccess: true,
  })
  const version = (await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      title: `${MARK}Offline links plan v1.0.0`,
      ...content,
    } as never,
    overrideAccess: true,
  })) as LessonBundleVersion
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: version.id },
    overrideAccess: true,
  })
  planId = plan.id
})

test.afterAll(async () => {
  if (fx) await setOnline(originalOnline)
  await fx?.teardown()
})

const fits = async (page: Page, width: number) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

/** The reading page opens as closed sections; open them all so the links can be seen. */
const openEveryLesson = (page: Page) =>
  page.evaluate(() => {
    for (const section of document.querySelectorAll('details.doc-disclosure'))
      (section as HTMLDetailsElement).open = true
  })

/** The Update page with a stubbed host helper: one update on a USB key, one from the internet. */
async function stubUpdates(page: Page) {
  await page.route('**/api/update-control/status', (route) =>
    route.fulfill({ json: { installed: 'v1.2', busy: false, backupsOK: true, past: [] } }),
  )
  await page.route('**/api/update-control/run', (route) =>
    route.fulfill({
      json: {
        candidates: (['usb', 'internet'] as const).map((source, index) => ({
          id: String(index + 1).repeat(64),
          source,
          version: 'v1.3',
          at: '2026-12-14T12:00:00Z',
          bytes: 800_000_000,
        })),
      },
    }),
  )
}

for (const width of [360, 1280]) {
  test(`an Offline school hides the internet features at ${width}px`, async ({ page }) => {
    await setOnline(false)
    await page.setViewportSize({ width, height: 900 })

    await page.goto(`${BASE}/login`)
    const credit = page.locator('.login-brandbar__logos')
    await expect(credit.getByRole('img', { name: 'ARES Education', exact: true })).toBeVisible()
    await expect(credit.getByRole('img', { name: 'SeaVuria', exact: true })).toBeVisible()
    await expect(credit.getByRole('link')).toHaveCount(0)

    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/guide`)
    const footer = page.locator('.guide-footer')
    await expect(footer).toContainText('Lesson Plans by ARES Education and SeaVuria')
    await expect(footer.getByRole('link')).toHaveCount(0)
    await expect(page.getByRole('link', { name: /Donate/ })).toHaveCount(0)
    await fits(page, width)

    await stubUpdates(page)
    await page.goto(`${BASE}/update`)
    await expect(page.getByText('Installed version v1.2', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Check the internet' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Look for updates' }).click()
    await expect(page.getByRole('heading', { name: 'USB key', exact: true })).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Phone or computer', exact: true }),
    ).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Internet', exact: true })).toHaveCount(0)
    await fits(page, width)

    await page.goto(`${BASE}/lessons/${planId}`)
    await openEveryLesson(page)
    const outside = page.locator(`a[href="${YOUTUBE}"]`)
    await expect(outside).toBeVisible()
    await expect(page.locator(`a[href="${YOUTUBE}"] + .tag`)).toHaveText('needs internet')
    await expect(page.locator(`a[href="${ARES_LOCAL}"]`)).toBeVisible()
    await expect(page.locator(`a[href="${ARES_LOCAL}"] + .tag`)).toHaveCount(0)
    await fits(page, width)
  })

  test(`an Online school shows them as before, with no labels, at ${width}px`, async ({ page }) => {
    await setOnline(true)
    await page.setViewportSize({ width, height: 900 })

    await page.goto(`${BASE}/login`)
    const credit = page.locator('.login-brandbar__logos')
    await expect(credit.getByRole('link', { name: 'ARES Education', exact: true })).toHaveAttribute(
      'href',
      'https://areseducation.org',
    )
    await expect(credit.getByRole('link', { name: 'SeaVuria', exact: true })).toHaveAttribute(
      'href',
      'https://www.seavuria.org',
    )

    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/guide`)
    await expect(page.getByRole('link', { name: 'Donate to ARES Education' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Donate to SeaVuria' })).toBeVisible()
    await expect(
      page.locator('.guide-footer').getByRole('link', { name: 'SeaVuria', exact: true }),
    ).toHaveAttribute('href', 'https://www.seavuria.org')

    await stubUpdates(page)
    await page.goto(`${BASE}/update`)
    await expect(page.getByRole('button', { name: 'Check the internet' })).toBeVisible()
    await page.getByRole('button', { name: 'Look for updates' }).click()
    await expect(page.getByRole('heading', { name: 'Internet', exact: true })).toBeVisible()

    await page.goto(`${BASE}/lessons/${planId}`)
    await openEveryLesson(page)
    await expect(page.locator(`a[href="${YOUTUBE}"]`)).toBeVisible()
    await expect(page.getByText('needs internet', { exact: true })).toHaveCount(0)
    await fits(page, width)
  })
}
