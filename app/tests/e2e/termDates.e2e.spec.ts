import { test, expect } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { panelRegion } from '../helpers/manageUi'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { termsInUse } from '../../src/lib/termDates'
import { TEST_SERVER_TODAY } from '../helpers/termDatesToday'

// Manage → System → Term dates (issue 878) on a 360px phone: the dates in use, where they came from,
// and a Site Administrator's password-confirmed change to one term.
let fx: RoleFixture
const clearCorrections = () =>
  fx.payload.updateGlobal({
    slug: 'system-settings',
    data: { termCorrections: [] },
    overrideAccess: true,
  })
test.beforeAll(async () => {
  fx = await setupRoleFixture()
  await clearCorrections()
})
test.afterAll(async () => {
  if (fx) {
    await clearCorrections()
    await fx.teardown()
  }
})

// ⚑ The test server's today for these rules is fixed (`TEST_SERVER_TODAY`, Mon 15 Feb 2027), so this
// change means the same whatever the real date: Term 3, 2027 is still to come and closes a week early.
const term = termsInUse().find((row) => row.key === '2027-T3')!
const later = '2027-10-29'

test('a Site Administrator changes a term at 360px, and can put the Ministry dates back', async ({
  page,
}) => {
  const width = 360
  await page.setViewportSize({ width, height: 800 })
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/manage?open=system,system.term-dates`)
  const panel = await panelRegion(page, 'Term dates')
  await expect(
    panel.getByText(/Ministry of Education circular MOE\.HQS\/3\/13\/3\/VOL I of 9 October 2025/),
  ).toBeVisible()
  await expect(
    panel.getByText('Today is in Term 1, 2027.'),
    `the test server's today must be ${TEST_SERVER_TODAY}`,
  ).toBeVisible()
  await expect(panel.getByRole('heading', { name: String(term.year) })).toBeVisible()

  // Term 1, 2027 has started: only its last day can change.
  await panel.getByRole('button', { name: 'Change Term 1, 2027' }).click()
  const running = panel.getByRole('form', { name: 'Change Term 1, 2027' })
  await expect(running.getByLabel('First day')).toBeDisabled()
  await expect(running.getByText(/only its last day can change/)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await running.getByRole('button', { name: 'Cancel' }).click()

  await panel.getByRole('button', { name: `Change ${term.label}` }).click()
  const form = panel.getByRole('form', { name: `Change ${term.label}` })
  await form.getByLabel('Last day').fill(later)
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Save term dates' })
  await dialog.getByLabel('Your password').fill(fx.password)
  await dialog.getByRole('button', { name: 'Save term dates' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(panel.getByText(/Changed by this school\. Ministry dates:/)).toBeVisible()
  expect(
    (await fx.payload.findGlobal({ slug: 'system-settings', overrideAccess: true }))
      .termCorrections?.[0],
  ).toMatchObject({ year: term.year, term: term.term, end: later })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

  await panel.getByRole('button', { name: `Change ${term.label}` }).click()
  await form.getByRole('button', { name: 'Use the Ministry dates' }).click()
  await dialog.getByLabel('Your password').fill(fx.password)
  await dialog.getByRole('button', { name: 'Save term dates' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(panel.getByText(/Changed by this school/)).toHaveCount(0)
})

test('other users do not see Term dates', async ({ page }) => {
  await loginAs(page, fx, 'subjectAdmin')
  await page.goto(`${BASE}/manage?open=system,system.term-dates`)
  await expect(page.getByRole('button', { name: 'Term dates' })).toHaveCount(0)
})
