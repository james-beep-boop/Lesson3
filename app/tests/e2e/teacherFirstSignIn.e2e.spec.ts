import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { setSchoolName } from '../../src/lib/setSchoolName'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { panelRegion } from '../helpers/manageUi'
import { decodeQr, rasterizePrintedPage, visiblePrintedText } from '../helpers/printedPage'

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
  test(`add people from typed rows at ${width}px`, async ({ page }) => {
    test.setTimeout(90_000)
    const people = [
      {
        first: `${MARK}Pat, Jr.`,
        last: 'Omondi',
        email: `${MARK}typed-pat-${width}@lesson3.local`.toLowerCase(),
      },
      {
        first: `${MARK}Sam`,
        last: 'O"Neil',
        email: `${MARK}typed-sam-${width}@lesson3.local`.toLowerCase(),
      },
    ]
    await page.setViewportSize({ width, height: 800 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/manage?open=users.accounts`)
    const accounts = await panelRegion(page, 'People')
    await accounts.getByRole('button', { name: 'Add people', exact: true }).click()
    const heading = page.getByRole('heading', { name: 'Add people', exact: true })
    await expect(heading.getByRole('button')).toHaveAttribute('aria-expanded', 'true')
    await expect(heading.getByRole('button')).toBeFocused()
    const form = heading.locator('..').locator('form')
    const remove = form.getByRole('button', { name: 'Remove person 2', exact: true })
    await expect(form.getByLabel('First name')).toHaveCount(3)
    await expect(remove).toHaveCSS('white-space', 'nowrap')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )

    async function fillPerson(index: number, first: string, last: string, email: string) {
      await form.getByLabel('First name').nth(index).fill(first)
      await form.getByLabel('Last name').nth(index).fill(last)
      await form.getByLabel('Email', { exact: true }).nth(index).fill(email)
    }

    await fillPerson(0, people[0].first, people[0].last, people[0].email)
    await fillPerson(2, people[1].first, people[1].last, people[1].email)
    await remove.click()
    await expect(form.getByLabel('Email', { exact: true }).nth(1)).toHaveValue(people[1].email)
    await form.getByRole('button', { name: '+ Add another person' }).click()
    await form.getByRole('button', { name: '+ Add another person' }).click()
    await expect(form.getByLabel('First name').nth(2)).toHaveValue('')
    await fillPerson(3, 'Already', 'Registered', fx.users.teacher.email)

    const fileEmail = `${MARK}mixed-${width}@lesson3.local`.toLowerCase()
    const file = form.getByLabel('Or choose a file')
    await file.setInputFiles({
      name: 'people.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(`First name,Last name,Email\n${MARK},File,${fileEmail}\n`),
    })
    const submit = form.getByRole('button', { name: 'Add people', exact: true })
    await submit.click()
    await expect(page.getByText('Use the rows or a file, not both.', { exact: true })).toBeVisible()
    expect(
      await fx.payload.count({
        collection: 'users',
        where: { email: { in: [...people.map(({ email }) => email), fileEmail] } },
      }),
    ).toMatchObject({ totalDocs: 0 })

    await file.setInputFiles([])
    await submit.click()
    const dialog = page.getByRole('dialog', { name: 'Teacher sign-in sheet' })
    await expect(dialog.getByRole('button', { name: 'Print sign-in sheet' })).toBeVisible()
    const codes: string[] = []
    for (const { first, last, email } of people) {
      const row = dialog.getByRole('row').filter({ hasText: email })
      await expect(row.getByRole('cell').first()).toHaveText(`${first} ${last}`)
      const code = await row.getByRole('cell').last().innerText()
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
      codes.push(code)
      expect(
        (await fx.payload.find({ collection: 'users', where: { email: { equals: email } } }))
          .docs[0]?.name,
      ).toBe(`${first} ${last}`)
    }
    await expect(
      page.getByText('Added 2 people: 0 ready to use, 2 with sign-in codes. 1 not added.'),
    ).toBeVisible()
    await expect(
      page.getByText(
        `Row 4 (Already Registered ${fx.users.teacher.email}) — This email already has an account.`,
      ),
    ).toBeVisible()
    await expect(
      page.getByText('At first sign-in, teachers tick the subjects they teach.', { exact: false }),
    ).toBeVisible()
    page.once('dialog', (confirmation) => confirmation.accept())
    await dialog.getByRole('button', { name: 'Add more people' }).click()
    await expect(dialog).toBeHidden()
    await expect(
      page.getByText('Added 2 people: 0 ready to use, 2 with sign-in codes. 1 not added.'),
    ).toBeHidden()
    await expect(form.getByLabel('First name')).toHaveCount(3)
    await expect(form.getByLabel('First name').first()).toHaveValue('')

    // Issue 982: on the ordinary sign-in page, with the code as a one-time temporary password.
    const signIn = async (email: string, password: string) => {
      await page.context().clearCookies()
      await page.goto(`${BASE}/login`)
      await page.getByLabel('Email', { exact: true }).fill(email)
      await page.getByLabel('Password', { exact: true }).fill(password)
      await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
    }
    const newPassword = `${fx.password}-own`
    for (const [index, { first, last, email }] of people.entries()) {
      // Lower case and no dash: the code is forgiven exactly as on the first sign-in page.
      await signIn(email, index === 1 ? codes[index].replace('-', '').toLowerCase() : codes[index])
      await expect(page.getByRole('heading', { name: 'Choose your password' })).toBeVisible()
      expect((await page.context().cookies()).some((c) => c.name === 'payload-token')).toBe(false)
      const name = page.getByLabel('Your name', { exact: true })
      await expect(name).toHaveValue(`${first} ${last}`)
      if (index === 0) await name.fill(`${first} Corrected`)
      await page.getByLabel('New password', { exact: true }).fill(newPassword)
      await page.getByLabel('Confirm password', { exact: true }).fill(`${newPassword}x`)
      await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
      await expect(
        page.getByText('The two passwords are not the same. Type them again.'),
      ).toBeVisible()
      await page.getByLabel('Confirm password', { exact: true }).fill(newPassword)
      await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
      expect(
        (await fx.payload.find({ collection: 'users', where: { email: { equals: email } } }))
          .docs[0]?.name,
      ).toBe(index === 0 ? `${first} Corrected` : `${first} ${last}`)

      // The code is used up; the new password signs in.
      await signIn(email, codes[index])
      await expect(
        page.getByText('We couldn’t sign you in with that email and password.'),
      ).toBeVisible()
      await signIn(email, newPassword)
      await page.waitForURL((url) => url.pathname !== '/login')
      expect((await page.context().cookies()).some((c) => c.name === 'payload-token')).toBe(true)
    }
  })

  test(`teacher upload, A4 sign-in sheet and first sign-in at ${width}px`, async ({ page }) => {
    test.setTimeout(90_000)
    const email = `${MARK}phone-${width}@lesson3.local`.toLowerCase()
    const secondEmail = `${MARK}second-${width}@lesson3.local`.toLowerCase()
    await page.setViewportSize({ width, height: 800 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/manage?open=users.import-teachers`)
    const heading = page.getByRole('heading', { name: 'Add people', exact: true })
    const form = heading.locator('..').locator('form')
    await form.getByLabel('Or choose a file').setInputFiles({
      name: 'teachers.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        `First name;Last name;Email\n${MARK}Pat;Teacher;${email}\n` +
          `${MARK}Sam;Teacher;${secondEmail}\nMissing;;bad@\n`,
      ),
    })
    await form.getByRole('button', { name: 'Add people', exact: true }).click()

    const dialog = page.getByRole('dialog', { name: 'Teacher sign-in sheet' })
    await expect(dialog.getByRole('heading', { name: SCHOOL_NAME })).toBeVisible()
    await expect(dialog.getByRole('link', { name: `${BASE}/login` })).toBeVisible()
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
    await expect(page.locator('#panel-users-import-teachers')).toBeHidden()
    await expect(firstRow.getByRole('cell').last()).toHaveCSS('border-bottom-style', 'dashed')
    const pdf = await PDFDocument.load(await page.pdf({ preferCSSPageSize: true }))
    expect(pdf.getPageCount()).toBe(1)
    const paper = pdf.getPage(0).getSize()
    expect(Math.abs(paper.width - 595)).toBeLessThan(2)
    expect(Math.abs(paper.height - 842)).toBeLessThan(2)
    await page.emulateMedia({ media: 'screen' })
    page.once('dialog', (confirmation) => confirmation.accept())
    await dialog.getByRole('button', { name: 'Close sheet' }).click()
    await expect(
      page.getByText('Added 2 people: 0 ready to use, 2 with sign-in codes. 1 not added.'),
    ).toBeVisible()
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

    await page.goto(`${BASE}/manage?open=users.accounts`)
    await page.getByLabel('Search users by name or email').fill(email)
    const people = await panelRegion(page, 'People')
    const pendingRow = people.locator('.lp-users__row').filter({ hasText: email })
    const pendingSummary = pendingRow.locator('.lp-users__summary')
    await expect(pendingSummary).toContainText('Has not signed in')
    await pendingSummary.click()
    // Issue 981: no access menus to switch off. The notice explains, and New sign-in code is in it.
    await expect(pendingRow.getByText(`${MARK}Pat hasn't signed in yet.`)).toBeVisible()
    await expect(pendingRow.getByRole('combobox')).toHaveCount(0)
    await expect(pendingRow.getByRole('checkbox', { name: /^Site administrator/ })).toHaveCount(0)
    await expect(pendingRow.getByRole('button', { name: 'Save access' })).toHaveCount(0)
    await pendingRow.getByRole('button', { name: 'New sign-in code', exact: true }).click()
    const freshSheet = page.getByRole('dialog', { name: 'Teacher sign-in sheet' })
    await expect(freshSheet.getByRole('button', { name: 'Print sign-in sheet' })).toBeVisible()
    const signInCode = String(
      await freshSheet
        .getByRole('row')
        .filter({ hasText: email })
        .getByRole('cell')
        .last()
        .textContent(),
    )
    expect(signInCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    expect(signInCode).not.toBe(replacementCode)
    page.once('dialog', (confirmation) => confirmation.accept())
    await freshSheet.getByRole('button', { name: 'Close sheet' }).click()
    await expect(freshSheet).toBeHidden()

    // The first sign-in page still works with a fresh code (issue 982 keeps it).
    await page.context().clearCookies()
    await page.goto(`${BASE}/login`)
    await page.getByRole('link', { name: 'First time? Use your code' }).click()
    await expect(page.getByRole('heading', { name: 'First sign-in' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await page.getByLabel('Name', { exact: true }).fill(`${MARK}Pat Corrected`)
    await page.getByLabel('Email', { exact: true }).fill(email)
    await page.getByLabel('Code', { exact: true }).fill(signInCode)
    await page.getByLabel('Password', { exact: true }).fill(fx.password)
    await page.getByRole('button', { name: 'Show password' }).click()
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text')
    await page.getByRole('button', { name: 'Hide password' }).click()
    await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
    await page.getByRole('button', { name: 'Skip for now' }).click()
    await page.waitForURL(`${BASE}/`)
    await expect(page.locator('.app-header')).toBeVisible()

    // Once they have signed in, the same row shows the Access grid and saving Can edit works. Access
    // is changed on a computer (issue 1142).
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.context().clearCookies()
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/manage?open=users.accounts`)
    await page.getByLabel('Search users by name or email').fill(email)
    const signedInPeople = await panelRegion(page, 'People')
    const signedInRow = signedInPeople.locator('.lp-users__row').filter({ hasText: email })
    await signedInRow.locator('.lp-users__summary').click()
    await expect(signedInRow.locator('.lp-users__summary-meta')).toContainText('Ready to use')
    await expect(signedInRow.getByRole('heading', { name: 'Access', exact: true })).toBeVisible()
    const editCell = signedInRow.getByRole('combobox', { name: `${fx.subject.name}, Grade 12` })
    await expect(editCell).toBeEnabled()
    await editCell.selectOption({ label: 'Can edit' })
    await signedInRow.getByRole('button', { name: 'Save access' }).click()
    await expect(editCell).toHaveValue('editor')
  })
}

/**
 * Issue 979: with a saved school address for teachers, the sign-in sheet, its QR code and Reveal
 * reset link all use it, even though Manage is open at another address (`BASE`).
 */
test('the saved school address is printed on the sheet, its QR code and reset links', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000)
  const SCHOOL_ADDRESS = 'http://ares.local:3001'
  const address = `${SCHOOL_ADDRESS}/login`
  expect(new URL(BASE).origin).not.toBe(SCHOOL_ADDRESS)
  // The names carry the fixture marker for cleanup. Keep the addresses short enough for one line.
  const emails = Array.from({ length: 10 }, (_, i) =>
    `teacher${i + 1}-${MARK.slice(-9, -1)}@example.test`.toLowerCase(),
  )
  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/manage?open=users.import-teachers`)
    // Saved only after Manage loaded, as from another tab: the sheet must still use it, because the
    // server reads it when it makes the codes.
    await fx.payload.updateGlobal({
      slug: 'system-settings',
      data: { schoolAddress: SCHOOL_ADDRESS },
      overrideAccess: true,
    })
    const form = page
      .getByRole('heading', { name: 'Add people', exact: true })
      .locator('..')
      .locator('form')
    await form.getByLabel('Or choose a file').setInputFiles({
      name: 'teachers.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        `First name;Last name;Email\n` +
          emails.map((email, i) => `${MARK}Teacher;Number ${i + 1};${email}\n`).join(''),
      ),
    })
    await form.getByRole('button', { name: 'Add people', exact: true }).click()

    const dialog = page.getByRole('dialog', { name: 'Teacher sign-in sheet' })
    await expect(dialog.getByRole('row')).toHaveCount(11)
    await expect(dialog.getByRole('link', { name: address })).toHaveAttribute('href', address)
    await expect(dialog.getByText('Connect to the school Wi-Fi (the ARES network).')).toBeVisible()
    await expect(
      dialog.getByText(
        'Sign in with your email address and your code from this list as the password.',
      ),
    ).toBeVisible()
    await expect(dialog.getByText('Or scan this on the school Wi-Fi')).toBeVisible()
    await expect(dialog.getByText('Other devices cannot open this address.')).toHaveCount(0)

    // Lay out print media at A4's printable size (210 × 297 mm less 12 mm margins).
    const printable = {
      width: Math.floor((186 / 25.4) * 96),
      height: Math.floor((273 / 25.4) * 96),
    }
    await page.setViewportSize(printable)
    await page.emulateMedia({ media: 'print' })
    const steps = [
      'Connect to the school Wi-Fi (the ARES network).',
      `Open ${address} (or scan the code below).`,
      'Sign in with your email address and your code from this list as the password.',
      'Choose your own password.',
    ]

    // The print styles size the QR code to at least 3 cm square.
    const qr = dialog.getByRole('img', { name: `QR code of ${address}` })
    await expect(qr).toBeVisible()
    const box = (await qr.boundingBox())!
    const threeCm = (3 / 2.54) * 96
    expect(box.width).toBeGreaterThanOrEqual(threeCm)
    expect(box.height).toBeGreaterThanOrEqual(threeCm)

    const pdfPath = testInfo.outputPath('sign-in-sheet.pdf')
    const pdfBytes = await page.pdf({ preferCSSPageSize: true, path: pdfPath })
    const pdf = await PDFDocument.load(pdfBytes)
    expect(pdf.getPageCount()).toBe(1)
    const paper = pdf.getPage(0).getSize()
    expect(Math.abs(paper.width - 595)).toBeLessThan(2)
    expect(Math.abs(paper.height - 842)).toBeLessThan(2)

    const png = await rasterizePrintedPage(pdfPath)
    const pngPath = testInfo.outputPath('sign-in-sheet.png')
    await writeFile(pngPath, png)
    expect(await decodeQr(pngPath)).toBe(address)
    const printedText = await visiblePrintedText(pdfPath, png)
    const printedSteps = printedText.replace(/\s+/g, ' ')
    const printedLines = printedText.split('\n').map((line) => line.trim().replace(/\s+/g, ' '))
    for (const step of [...steps, 'Or scan this on the school Wi-Fi']) {
      expect(printedSteps).toContain(step)
    }
    for (const email of emails) {
      const code = await dialog
        .getByRole('row')
        .filter({ hasText: email })
        .getByRole('cell')
        .last()
        .innerText()
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
      expect(printedLines, `printed row for ${email}`).toEqual(
        expect.arrayContaining([expect.stringContaining(`${email} ${code}`)]),
      )
    }
    await page.emulateMedia({ media: 'screen' })
    await page.setViewportSize({ width: 1280, height: 800 })
    page.once('dialog', (confirmation) => confirmation.accept())
    await dialog.getByRole('button', { name: 'Close sheet' }).click()

    await page.goto(`${BASE}/manage?open=users.accounts`)
    await page.getByLabel('Search users by name or email').fill(fx.users.teacher.email)
    const people = await panelRegion(page, 'People')
    const row = people.locator('.lp-users__row').filter({ hasText: fx.users.teacher.email })
    await row.locator('.lp-users__summary').click()
    await row.getByRole('button', { name: 'Make a password reset', exact: true }).click()
    const link = row.getByLabel(/Password reset link/)
    await expect(link).toHaveValue(/^http:\/\/ares\.local:3001\/reset-password\?token=/)
    const resetQr = row.getByRole('img', { name: /^QR code of the password reset link for / })
    const resetQrPath = testInfo.outputPath('fixture-reset-qr.png')
    await resetQr.screenshot({ path: resetQrPath })
    expect(await decodeQr(resetQrPath)).toBe(await link.inputValue())
  } finally {
    await fx.payload.updateGlobal({
      slug: 'system-settings',
      data: { schoolAddress: null },
      overrideAccess: true,
    })
  }
})

test('typed passwords make accounts ready for sign-in and access before the teacher arrives', async ({
  page,
}) => {
  const ready = `${MARK}ready-typed@lesson3.local`.toLowerCase()
  const code = `${MARK}code-typed@lesson3.local`.toLowerCase()
  const password = 'teacher starting password'
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/manage?open=users.import-teachers`)
  const form = page
    .getByRole('heading', { name: 'Add people', exact: true })
    .locator('..')
    .locator('form')
  for (const [index, [label, email]] of [
    ['Ready', ready],
    ['Code', code],
  ].entries()) {
    await form.getByLabel('First name').nth(index).fill(`${MARK}${label}`)
    await form.getByLabel('Last name').nth(index).fill('Teacher')
    await form.getByLabel('Email', { exact: true }).nth(index).fill(email)
  }
  await form.getByLabel('Password (optional)').first().fill(password)
  const change = form.getByRole('checkbox', {
    name: 'Ask them to choose their own password when they first sign in',
  })
  await expect(change).not.toBeChecked()
  await change.check()
  await form.getByRole('button', { name: 'Add people', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Teacher sign-in sheet' })
  await expect(sheet.getByRole('row')).toHaveCount(2)
  await expect(sheet.getByText(code, { exact: true })).toBeVisible()
  await expect(sheet.getByText(ready, { exact: true })).toHaveCount(0)
  await expect(
    page.getByText('Added 2 people: 1 ready to use, 1 with a sign-in code. 0 not added.'),
  ).toBeVisible()
  page.once('dialog', (confirmation) => confirmation.accept())
  await sheet.getByRole('button', { name: 'Close sheet' }).click()

  await page.goto(`${BASE}/manage?open=users.accounts`)
  await page.getByLabel('Search users by name or email').fill(ready)
  const people = await panelRegion(page, 'People')
  const row = people.locator('.lp-users__row').filter({ hasText: ready })
  const summary = row.locator('.lp-users__summary')
  await expect(summary).toContainText('Ready to use')
  await summary.click()
  await expect(row.getByRole('heading', { name: 'Access', exact: true })).toBeVisible()
  const access = row.getByRole('combobox', { name: `${fx.subject.name}, Grade 12` })
  await access.selectOption({ label: 'Can edit' })
  await row.getByRole('button', { name: 'Save access' }).click()
  await expect(page.getByText(`Saved access for ${MARK}Ready Teacher.`)).toBeVisible()

  await page.context().clearCookies()
  await page.goto(`${BASE}/login`)
  await page.getByLabel('Email', { exact: true }).fill(ready)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Choose your password' })).toBeVisible()
  await page.goto(`${BASE}/manage`)
  await expect(page).toHaveURL(`${BASE}/choose-password`)
  const chosen = 'my own teacher password'
  await page.getByLabel('New password', { exact: true }).fill(chosen)
  await page.getByLabel('Confirm password', { exact: true }).fill(chosen)
  await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
})
