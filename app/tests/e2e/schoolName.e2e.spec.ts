import { test, expect } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setOnlineSchool, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { setSchoolName } from '../../src/lib/setSchoolName'

let fx: RoleFixture
let original: string
let originalOnline = false
const NAME = 'Kisumu Boys High School'
test.beforeAll(async () => {
  fx = await setupRoleFixture()
  original =
    (await fx.payload.findGlobal({ slug: 'system-settings', overrideAccess: true })).schoolName ??
    ''
  // Ensure Discussions is available for this display test, independently of prior suites.
  await fx.payload.updateGlobal({
    slug: 'system-settings',
    data: { features: { forumEnabled: true } },
    overrideAccess: true,
  })
  // The credit links below are an Online school's (issue 897); `onlineSchool.e2e` covers Offline.
  originalOnline = await setOnlineSchool(fx.payload, true)
})
test.afterAll(async () => {
  if (fx) await setOnlineSchool(fx.payload, originalOnline)
  if (fx) await setSchoolName(fx.payload, original)
  await fx?.teardown()
})

test('an unset name leaves the existing sign-in, tab, menu and headings unchanged', async ({
  page,
}) => {
  await setSchoolName(fx.payload, '')
  await page.goto(`${BASE}/login`)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    /^Great lessons\.\s*Ready to teach\.$/,
  )
  await expect(page).toHaveTitle('Sign in — Boresha Learning')
  await expect(page.locator('.school-name')).toHaveCount(0)
  await loginAs(page, fx, 'siteAdmin')
  for (const route of ['/', '/discuss', '/manage']) {
    await page.goto(`${BASE}${route}`)
    await expect(page.locator('.school-name')).toHaveCount(0)
    await page.getByRole('button', { name: /^Account menu/ }).click()
    await expect(page.locator('.user-menu__dropdown .school-name')).toHaveCount(0)
  }
})

test('Save changes keeps the school name and feature after reload; Cancel leaves them unchanged', async ({
  page,
}) => {
  await setSchoolName(fx.payload, '')
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/manage?open=system,system.features`)
  await page.getByRole('textbox', { name: 'School name', exact: true }).fill(`  ${NAME}  `)
  const discussions = page.getByLabel('Discussions enabled')
  await discussions.check()
  await page.getByRole('button', { name: 'Save changes', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: 'Save settings' })
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(
    (await fx.payload.findGlobal({ slug: 'system-settings', overrideAccess: true })).schoolName,
  ).toBe('')
  await page.getByRole('button', { name: 'Save changes', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'Save settings' })
  await dialog.getByLabel('Your password').fill(fx.password)
  const response = page.waitForResponse(
    (r) => r.url().endsWith('/system-settings/save') && r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: 'Save settings', exact: true }).click()
  expect((await response).status()).toBe(200)
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.lp-manage > .school-name')).toHaveText(NAME)
  await expect(page.getByLabel('Discussions enabled')).toBeChecked()
})

for (const width of [1280, 390]) {
  test(`the sign-in wording, the top-bar site links and the footer at ${width}px`, async ({
    page,
  }) => {
    await setSchoolName(fx.payload, '')
    await page.setViewportSize({ width, height: 850 })
    await page.goto(`${BASE}/login`)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      /^Great lessons\.\s*Ready to teach\.$/,
    )
    await expect(
      page.getByRole('heading', { name: 'Content Manager', exact: true }).locator('..'),
    ).toHaveText(
      'Content ManagerFind lesson plans and presentations, improve them, and share your changes.',
    )
    const credit = page.locator('.login-brandbar__logos')
    // The logo files load for a signed-out visitor, at the size the page gives for them.
    for (const image of await credit.getByRole('img').all())
      await expect
        .poll(() =>
          image.evaluate((el) => {
            const img = el as HTMLImageElement
            return img.naturalHeight > 0 && img.naturalHeight === Number(img.getAttribute('height'))
          }),
        )
        .toBe(true)
    const icon = page.locator('.login-brandbar .brand__icon')
    await expect
      .poll(() => icon.evaluate((el) => (el as HTMLImageElement).naturalHeight))
      .toBeGreaterThan(0)
    const size = width > 760 ? 60 : 36
    expect(await icon.boundingBox()).toMatchObject({ width: size, height: size })
    await expect(page.locator('.login-brandbar__more')).toBeVisible({ visible: width > 960 })
    for (const [name, href] of [
      ['ARES Education', 'https://areseducation.org'],
      ['SeaVuria', 'https://www.seavuria.org'],
    ] as const) {
      const link = credit.getByRole('link', { name, exact: true })
      await expect(link).toHaveAttribute('href', href)
      await expect(link).toHaveAttribute('target', '_blank')
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    }
    const footer = page.locator('.login-footer')
    await expect(footer).not.toContainText('By ARES Education')
    await expect(footer.locator('.app-version')).toBeVisible()
    const header = page.locator('.login-brandbar')
    expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(await credit.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(
      width,
    )
  })
}

for (const [width, height] of [
  [320, 640],
  [360, 640],
  [760, 900],
] as const) {
  test(`the sign-in header and buttons fit a phone at ${width} x ${height}`, async ({ page }) => {
    await setSchoolName(fx.payload, NAME)
    await page.setViewportSize({ width, height })
    await page.goto(`${BASE}/login`)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    // The icon and the name are on one row, centred together (issue 1305).
    const icon = (await page.locator('.login-brandbar .brand__icon').boundingBox())!
    const name = (await page.locator('.login-brandbar .brand').boundingBox())!
    expect([icon.width, icon.height]).toEqual([36, 36])
    expect(name.height, 'the name is on one row').toBeLessThan(36)
    expect(name.x).toBeGreaterThanOrEqual(icon.x + icon.width)
    expect((icon.x + name.x + name.width) / 2).toBeCloseTo(width / 2, 0)
    const line = (await page.locator('.login-brandbar__line').boundingBox())!
    expect(line.height, 'the line is on one row').toBeLessThan(30)
    expect(line.x + line.width / 2, 'and centred').toBeCloseTo(width / 2, 0)
    // ARES at the left edge and SeaVuria at the right, with the same gap to the screen.
    const logos = page.locator('.login-brandbar__logos')
    const ares = (await logos.getByRole('img', { name: 'ARES Education' }).boundingBox())!
    const seavuria = (await logos.getByRole('img', { name: 'SeaVuria' }).boundingBox())!
    expect([ares.height, seavuria.height]).toEqual([30, 30])
    expect(width - (seavuria.x + seavuria.width)).toBeCloseTo(ares.x, 0)
    expect(ares.y).toBeGreaterThanOrEqual(line.y + line.height)
    if (width === 360) {
      for (const name of ['Classroom Navigator', 'Content Manager']) {
        const button = (await page.getByRole('button', { name, exact: true }).boundingBox())!
        expect(button.y + button.height, `${name} shows without scrolling`).toBeLessThan(height)
      }
    }
  })
}

for (const width of [1280, 375]) {
  test(`school name appears in the sign-in heading, site headings and menu at ${width}px`, async ({
    page,
  }, testInfo) => {
    await setSchoolName(fx.payload, NAME)
    await page.setViewportSize({ width, height: 850 })
    await page.goto(`${BASE}/login`)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(NAME)
    await expect(page.locator('.login-brandbar .brand')).toHaveText('Boresha Learning')
    await expect(page).toHaveTitle('Sign in — Boresha Learning')
    await loginAs(page, fx, 'siteAdmin')
    for (const [route, heading, tab] of [
      ['/', 'Lesson Plans', 'Lessons'],
      ['/discuss', 'Discussions', 'Discuss'],
      ['/manage', 'Manage', 'Manage'],
    ]) {
      await page.goto(`${BASE}${route}`)
      await expect(page).toHaveTitle(`${tab} · Content Manager`)
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
      await expect(page.locator('.school-name')).toHaveText(NAME)
      const header = page.getByRole('banner')
      await expect(header.getByRole('link', { name: 'Content Manager', exact: true })).toHaveText(
        'Boresha LearningContent Manager',
      )
      await expect(header).not.toContainText(NAME)
      expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await page.getByRole('button', { name: /^Account menu/ }).click()
      await expect(page.locator('.user-menu__dropdown > .school-name').first()).toHaveText(NAME)
      expect(
        await page
          .locator('.user-menu__dropdown')
          .evaluate((el) => el.getBoundingClientRect().right),
      ).toBeLessThanOrEqual(width)
      await page.screenshot({
        path: testInfo.outputPath(`school-name-${heading}-${width}.png`),
        fullPage: true,
      })
      await page.getByRole('button', { name: /^Account menu/ }).click()
    }
    await page.goto(`${BASE}/manage?open=system,system.features`)
    const input = page.getByRole('textbox', { name: 'School name', exact: true })
    await expect(input).toHaveValue(NAME)
    expect(await input.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(
      width,
    )
    if (width === 375)
      expect(
        await input.evaluate((el) => el.getBoundingClientRect().height),
      ).toBeGreaterThanOrEqual(44)
  })
}
