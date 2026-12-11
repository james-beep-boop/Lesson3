import { expect, test } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { setSchoolName } from '../../src/lib/setSchoolName'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { openPanel } from '../helpers/manageUi'

let fx: RoleFixture
let previousSchoolName = ''
const SCHOOL_NAME = 'Sample Secondary School'

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  previousSchoolName =
    (await fx.payload.findGlobal({ slug: 'system-settings', overrideAccess: true })).schoolName ??
    ''
  await setSchoolName(fx.payload, SCHOOL_NAME)
})

test.afterAll(async () => {
  if (fx) await setSchoolName(fx.payload, previousSchoolName)
  await fx?.teardown()
})

for (const width of [360, 1280]) {
  test(`teacher upload, A4 sign-in sheet and first sign-in at ${width}px`, async ({ page }) => {
    test.setTimeout(90_000)
    const email = `${MARK}phone-${width}@lesson3.local`.toLowerCase()
    const secondEmail = `${MARK}second-${width}@lesson3.local`.toLowerCase()
    await page.setViewportSize({ width, height: 800 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/admin?open=users.import-teachers`)
    await openPanel(page, 'Users')
    await openPanel(page, 'Add teachers from a file')
    await page.getByLabel('Teacher CSV file').setInputFiles({
      name: 'teachers.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        `First name;Last name;Email\n${MARK}Pat;Teacher;${email}\n` +
          `${MARK}Sam;Teacher;${secondEmail}\nMissing;;bad@\n`,
      ),
    })
    await page.getByRole('button', { name: 'Add teachers', exact: true }).click()

    const dialog = page.getByRole('dialog', { name: 'Teacher sign-in sheet' })
    await expect(dialog.getByRole('heading', { name: SCHOOL_NAME })).toBeVisible()
    await expect(dialog.getByRole('link', { name: `${BASE}/first-sign-in` })).toBeVisible()
    await expect(dialog.getByText('Codes work once, until', { exact: false })).toBeVisible()
    const firstRow = dialog.getByRole('row').filter({ hasText: email })
    const code = await firstRow.getByRole('cell').last().textContent()
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    expect(await dialog.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(
      await dialog.evaluate((el) => el.clientWidth),
    )

    page.once('dialog', (confirmation) => confirmation.dismiss())
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    page.once('dialog', (confirmation) => confirmation.dismiss())
    await dialog.getByRole('button', { name: 'Close sheet' }).click()
    await expect(dialog).toBeVisible()
    await expect(firstRow.getByRole('cell').last()).toHaveText(String(code))

    await page.emulateMedia({ media: 'print' })
    await expect(dialog.locator('.modal__title')).toHaveCSS('display', 'none')
    await expect(dialog.getByRole('heading', { name: SCHOOL_NAME })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Print sign-in sheet' })).toBeHidden()
    await expect(page.getByRole('button', { name: 'Add teachers from a file' })).toBeHidden()
    await expect(firstRow.getByRole('cell').last()).toHaveCSS('border-bottom-style', 'dashed')
    const pdf = await PDFDocument.load(await page.pdf({ preferCSSPageSize: true }))
    expect(pdf.getPageCount()).toBe(1)
    const paper = pdf.getPage(0).getSize()
    expect(Math.abs(paper.width - 595)).toBeLessThan(2)
    expect(Math.abs(paper.height - 842)).toBeLessThan(2)
    await page.emulateMedia({ media: 'screen' })
    page.once('dialog', (confirmation) => confirmation.accept())
    await dialog.getByRole('button', { name: 'Close sheet' }).click()
    await expect(page.getByText('2 added, 1 not added')).toBeVisible()
    await expect(page.getByText('Line 4 — First or last name is missing.')).toBeVisible()

    const { docs: deleted } = await fx.payload.delete({
      collection: 'users',
      where: { email: { equals: secondEmail } },
      overrideAccess: true,
    })
    expect(deleted).toHaveLength(1)
    await page.getByRole('button', { name: "New codes for people who haven't signed in" }).click()
    await expect(dialog.getByRole('row')).toHaveCount(2)
    const replacementCode = await firstRow.getByRole('cell').last().textContent()
    expect(replacementCode).not.toBe(code)
    page.once('dialog', (confirmation) => confirmation.accept())
    await dialog.getByRole('button', { name: 'Close sheet' }).click()

    await page.context().clearCookies()
    await page.goto(`${BASE}/login`)
    await page.getByRole('link', { name: 'First time? Use your code' }).click()
    await expect(page.getByRole('heading', { name: 'First sign-in' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await page.getByLabel('Name', { exact: true }).fill(`${MARK}Pat Corrected`)
    await page.getByLabel('Email', { exact: true }).fill(email)
    await page.getByLabel('Code', { exact: true }).fill(String(replacementCode))
    await page.getByLabel('Password', { exact: true }).fill(fx.password)
    await page.getByRole('button', { name: 'Show password' }).click()
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text')
    await page.getByRole('button', { name: 'Hide password' }).click()
    await page.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
    await page.getByRole('button', { name: "I don't teach these. Skip" }).click()
    await page.waitForURL(`${BASE}/`)
    await expect(page.locator('.app-header')).toBeVisible()
  })
}
