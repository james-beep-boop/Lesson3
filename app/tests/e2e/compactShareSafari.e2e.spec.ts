/**
 * Issue 621 in the browser: compact controls are one size at every width and orientation, the lesson
 * Share menu is ~312px and stays inside the screen beside its trigger, each document's buttons sit in
 * a right-aligned column beside its label, and lesson headings keep one type size across rotation.
 *
 * The fixture's own version has no Final Explanation, so there would be no Teacher Key row. This spec
 * makes an Official version that has one (and a filled Summary Table).
 *
 * ⚑ The heading check runs in Chromium, which has no iOS text autosizing, so it guards against CSS
 * that changes heading sizes by width or orientation. It cannot show the iOS Safari fix itself, and
 * no test here can: that needs iOS WebKit, which the owner checks on an iPhone. The declaration iOS
 * WebKit reads is guarded where it can be: `tests/unit/safariTextSizeShareMenu.spec.ts` runs Next's
 * production CSS minifier over both shared stylesheets, and `tests/http/safariTextSize.http.spec.ts`
 * checks the served production CSS (that one needs the running app and Postgres).
 */
import { test, expect, type Page } from '@playwright/test'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  const base = minimalBundleContent()
  const version = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    overrideAccess: true,
    data: {
      ...base,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.1',
      title: `${MARK}Plan with a teacher key`,
      author: fx.users.editor.id,
      sourceVersion: fx.version.id,
      finalExplanation: {
        subjectLabel: 'Biology',
        instructions: 'Explain your thinking.',
        sections: [{ title: 'Evidence', prompt: 'What happened?', exemplar: 'The model answer.' }],
        rubric: [{ criterion: 'Clarity', excellent: '4', proficient: '3', developing: '2' }],
      },
      summaryTable: {
        subStrand: 'Probe',
        drivingQuestion: 'Why?',
        lessons: [{ number: 1, title: 'One', observed: 'o', learned: 'l', explained: 'e' }],
      },
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    overrideAccess: true,
    data: { officialVersion: version.id },
  })
})

test.afterAll(async () => {
  await fx?.teardown()
})

const SIZES = [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
  { width: 844, height: 390 }, // phone landscape
  { width: 1280, height: 800 },
]
const GUTTER = 16

/** Heights of the visible elements a locator matches (a phone hides Word). */
const visibleHeights = (page: Page, selector: string) =>
  page
    .locator(selector)
    .evaluateAll((els) =>
      els
        .filter((el) => el.getClientRects().length > 0)
        .map((el) => el.getBoundingClientRect().height),
    )

/** Open Share and check the panel's size, bounds, alignment and document rows. */
async function checkShareMenu(page: Page, at: string, width: number, label = 'Share ▾') {
  const share = page.getByRole('button', { name: label })
  const t = (await share.boundingBox())!
  // The full-size trigger keeps its size: 38px, and the 44px touch target on a ≤640px screen.
  expect(t.height, `Share trigger, ${at}`).toBeCloseTo(width <= 640 ? 44 : 38, 0)
  await share.click()
  const menu = page.locator('.share-menu')
  await expect(menu).toBeVisible()
  const usable = await page.evaluate(() => document.documentElement.clientWidth)
  const m = (await menu.boundingBox())!
  expect(m.x, `menu left edge, ${at}`).toBeGreaterThanOrEqual(0)
  expect(m.x + m.width, `menu right edge, ${at}`).toBeLessThanOrEqual(usable)
  expect(m.width, `menu width, ${at}`).toBeCloseTo(Math.min(312, usable - 2 * GUTTER), 0)
  // Hung from Share's right edge when that fits, else from its left edge when that fits; the gutter
  // fallback is accepted only when both would overflow the screen.
  const shareRight = t.x + t.width
  if (shareRight - m.width >= 0) {
    expect(m.x + m.width, `menu hangs from Share's right edge, ${at}`).toBeCloseTo(shareRight, 0)
  } else if (t.x + m.width <= usable) {
    expect(m.x, `menu hangs from Share's left edge, ${at}`).toBeCloseTo(t.x, 0)
  } else {
    expect(m.x, `menu inside the left gutter, ${at}`).toBeGreaterThanOrEqual(GUTTER - 1)
    expect(m.x + m.width, `menu inside the right gutter, ${at}`).toBeLessThanOrEqual(
      usable - GUTTER + 1,
    )
  }

  const rows = menu.locator('.share-menu__row')
  await expect(rows.filter({ hasText: 'Teacher Key' })).toHaveCount(1)
  for (const row of await rows.all()) {
    const name = `${await row.locator('> :first-child').innerText()}, ${at}`
    const [r, label, buttons] = await Promise.all([
      row.boundingBox(),
      row.locator('> :first-child').boundingBox(),
      row.locator('.share-menu__formats').boundingBox(),
    ])
    expect(buttons!.x, `buttons beside the label: ${name}`).toBeGreaterThanOrEqual(
      label!.x + label!.width - 1,
    )
    expect(buttons!.x + buttons!.width, `buttons right-aligned: ${name}`).toBeCloseTo(
      r!.x + r!.width - (await row.evaluate((el) => parseFloat(getComputedStyle(el).paddingRight))),
      0,
    )
  }
  for (const h of await visibleHeights(page, '.share-menu__formats .btn')) {
    expect(h, `Share compact button, ${at}`).toBeCloseTo(26, 0)
  }
  // Word downloads keep their phone-width rule.
  await expect(menu.locator('button[aria-label$="as Word"]').first()).toBeVisible({
    visible: width > 640,
  })
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
}

for (const [role, name] of [
  ['teacher', 'a Teacher'],
  ['editor', 'a Teacher with editing access'],
] as const) {
  test(`compact controls stay 26px and the Share menu fits at every width for ${name}`, async ({
    page,
  }) => {
    await loginAs(page, fx, role)
    const row = page.locator('.substrand-row', { hasText: `${MARK}Sub-strand` })
    for (const [index, size] of SIZES.entries()) {
      const at = `${role} at ${size.width}×${size.height}`
      await page.setViewportSize(size)

      // Catalogue: the row's PDF/Word pills, and for the editor the compact versions chip.
      await page.goto(`${BASE}/`)
      // Open the strand on the first visit. This browser restores it on later visits.
      if (index === 0) {
        await page
          .locator('.strand-section')
          .filter({ has: row })
          .locator('summary.strand-head')
          .click()
      }
      await expect(row.locator('.btn.btn--compact').first()).toBeVisible()
      if (role === 'editor') await expect(row.locator('.substrand-versions .btn')).toBeVisible()
      const pills = await row
        .locator('.btn.btn--compact')
        .evaluateAll((els) =>
          els
            .filter((el) => el.getClientRects().length > 0)
            .map((el) => el.getBoundingClientRect().height),
        )
      expect(pills.length, `catalogue compact controls, ${at}`).toBeGreaterThan(0)
      for (const h of pills) expect(h, `catalogue compact control, ${at}`).toBeCloseTo(26, 0)

      await page.goto(`${BASE}/lessons/${fx.plan.id}`)
      await checkShareMenu(page, at, size.width, role === 'teacher' ? 'More ▾' : 'Share ▾')
    }
  })
}

test('the Share menu stays on screen when the Share trigger wraps to the start of a line', async ({
  page,
}) => {
  await loginAs(page, fx, 'editor')
  for (const size of SIZES) {
    await page.setViewportSize(size)
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    // Force the wrap: the PDF/Word pair takes a whole line, so Share starts the next one.
    await page.addStyleTag({ content: '.export-bar .doc-buttons--toolbar { flex-basis: 100%; }' })
    const [pdf, share] = await Promise.all([
      page.getByRole('button', { name: 'PDF', exact: true }).first().boundingBox(),
      page.getByRole('button', { name: 'Share ▾' }).boundingBox(),
    ])
    expect(share!.y, `Share wrapped, ${size.width}px`).toBeGreaterThan(pdf!.y + pdf!.height - 1)
    await checkShareMenu(page, `wrapped at ${size.width}×${size.height}`, size.width)
  }
})

test('lesson headings keep one type size across rotation, landscape load and opening a lesson', async ({
  page,
}) => {
  await loginAs(page, fx, 'teacher')
  const titleSizes = () =>
    page
      .locator('.doc-disclosure__title')
      .evaluateAll((els) => els.map((el) => getComputedStyle(el).fontSize))
  const url = `${BASE}/lessons/${fx.plan.id}`

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(url)
  const portrait = await titleSizes()
  expect(portrait.length, 'Unit overview and lesson headings').toBeGreaterThan(1)
  expect(new Set(portrait).size, 'one size for every heading').toBe(1)

  await page.setViewportSize({ width: 844, height: 390 }) // rotate
  expect(await titleSizes(), 'after rotating').toEqual(portrait)

  await page.goto(url) // load directly in landscape
  expect(await titleSizes(), 'landscape load').toEqual(portrait)

  await page.locator('.doc-disclosure[data-lesson] > summary').first().click() // open a lesson
  expect(await titleSizes(), 'after opening a lesson in landscape').toEqual(portrait)
})
