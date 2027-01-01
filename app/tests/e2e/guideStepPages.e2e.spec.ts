/**
 * The step-by-step Guide pages (issue 1449) as teachers meet them: reached from the Guide menu, with
 * every picture in place and no wider than the text, on a laptop and on a phone.
 *
 * ⚑ The file's name keeps it beside `guidePictures.e2e.spec.ts`, so CI runs both in one shard. When
 * CI captures pictures, agentd saves them in the files of the shard that reports a missing picture.
 */
import { expect, test } from '@playwright/test'

import { STEP_GUIDES } from '../../src/components/Guide/steps'
import { manageColleagues } from '../../src/components/Guide/steps/manageColleagues'
import {
  pictureFiles,
  stepGuidePath,
  type StepGuide,
} from '../../src/components/Guide/steps/stepGuide'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setClassroomManager, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

/**
 * The pages whose steps everyone can do, so they never tell a Teacher how to ask for editing access.
 * Every other page must. Add a page here only when its route passes `canEdit` for everyone.
 */
const FOR_EVERYONE = new Set(['discuss', 'classroom-navigator'])
/** Administrators' pages name who each step is for, and show each administrator only their own. */
const forAdmins = (guide: StepGuide) => guide.steps.every(({ who }) => who !== undefined)
const teacherPages = STEP_GUIDES.filter((guide) => !forAdmins(guide))
const adminPages = STEP_GUIDES.filter(forAdmins)
const menuVisits = [
  ...teacherPages.map((guide) => ({ guide, role: 'teacher' as const, label: 'Teacher' })),
  ...(
    [
      ['siteAdmin', 'Site administrator', 'site'],
      ['subjectAdmin', 'Subject-grade administrator', 'sga'],
    ] as const
  ).flatMap(([role, label, audience]) =>
    adminPages
      .map((guide) => ({
        guide: { ...guide, steps: guide.steps.filter(({ who }) => who!.includes(audience)) },
        role,
        label,
      }))
      .filter(({ guide }) => guide.steps.length > 0),
  ),
]

let fx: RoleFixture
let classroomManagerWas = false
test.beforeAll(async () => {
  fx = await setupRoleFixture()
  // The Classroom Navigator page and its menu item exist only where it is switched on.
  classroomManagerWas = await setClassroomManager(fx.payload, true)
})
test.afterAll(async () => {
  if (fx) await setClassroomManager(fx.payload, classroomManagerWas)
  await fx?.teardown()
})

for (const step of STEP_GUIDES) {
  test(`${step.title}: a signed-out visitor is sent to sign in`, async ({ page }) => {
    await page.goto(`${BASE}${stepGuidePath(step)}`)
    await expect(page).toHaveURL(new RegExp(`/login\\?next=%2Fguide%2F${step.slug}$`))
  })
}

for (const step of teacherPages) {
  test(`${step.title}: a Teacher with editing access gets no line about asking for it`, async ({
    page,
  }) => {
    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}${stepGuidePath(step)}`)
    await expect(page.locator('.guide-step h2')).toHaveCount(step.steps.length)
    await expect(page.getByText('You need editing access')).toHaveCount(0)
  })
}

for (const [role, label] of [
  ['teacher', 'Teacher'],
  ['editor', 'Teacher with editing access'],
] as const) {
  test(`Manage colleagues: a ${label} has no menu link and gets a 404`, async ({ page }) => {
    await loginAs(page, fx, role)
    await page.getByRole('button', { name: 'Guide', exact: true }).click()
    await expect(
      page.getByRole('link', { name: 'Manage colleagues, opens in a new tab' }),
    ).toHaveCount(0)
    expect((await page.goto(`${BASE}${stepGuidePath(manageColleagues)}`))?.status()).toBe(404)
  })
}

for (const [width, height] of [
  [1366, 768],
  [390, 844],
]) {
  test.describe(`at ${width}px`, () => {
    // For the context, not the page: the Guide menu opens the step page in a new tab.
    test.use({ viewport: { width, height } })

    for (const { guide: step, role, label } of menuVisits) {
      test(`${step.title} opens from the Guide menu with its pictures for a ${label}`, async ({
        page,
      }) => {
        await loginAs(page, fx, role)
        await page.getByRole('button', { name: 'Guide', exact: true }).click()
        const opened = page.waitForEvent('popup')
        await page.getByRole('link', { name: `${step.title}, opens in a new tab` }).click()
        const guide = await opened
        await expect(guide).toHaveURL(`${BASE}${stepGuidePath(step)}`)
        await expect(guide.getByRole('heading', { level: 1, name: step.title })).toBeVisible()
        await expect(guide.locator('.guide-step h2')).toHaveCount(step.steps.length)
        if (adminPages.some(({ slug }) => slug === step.slug)) {
          await expect(guide.locator('.guide-step h2')).toHaveText(
            step.steps.map(({ title }, index) => `${index + 1}. ${title}`),
          )
        }

        const column = (await guide.locator('.guide').boundingBox())!
        const pictures = guide.locator('.guide-step__picture img')
        await expect(pictures).toHaveCount(pictureFiles(step).length)
        for (const picture of await pictures.all()) {
          const src = await picture.getAttribute('src')
          await expect
            .poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth), {
              message: `${src} is missing. Commit the Guide picture to app/public.`,
            })
            .toBeGreaterThan(0)
          expect((await picture.boundingBox())!.width).toBeLessThanOrEqual(column.width)
        }
        expect(
          await guide.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
          'sideways scroll',
        ).toBeLessThanOrEqual(0)
        await test.info().attach(`${step.slug}-${role}-${width}px`, {
          body: await guide.screenshot({ fullPage: true }),
          contentType: 'image/png',
        })

        const ask = guide.getByRole('link', { name: 'See how to ask for editing access' })
        if (role !== 'teacher' || FOR_EVERYONE.has(step.slug)) {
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
