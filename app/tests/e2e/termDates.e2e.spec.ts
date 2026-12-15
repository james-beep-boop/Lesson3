import { test, expect } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { panelRegion } from '../helpers/manageUi'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { nairobiDay, termsInUse } from '../../src/lib/termDates'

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

// ⚑ The server checks a change against its own today: from the real date, the first shipped term
// still open (last day today or later) closes one day later, a change it accepts on every day up to
// the last shipped term's last day. After that the app needs the next circular, and this says so.
const today = nairobiDay(new Date())
const target = termsInUse().find((term) => term.end >= today)
const later = target
  ? new Date(Date.parse(`${target.end}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
  : ''

test('a Site Administrator changes a term at 360px, and can put the Ministry dates back', async ({
  page,
}) => {
  expect(target, `every shipped term ended by ${today}: add the next circular`).toBeDefined()
  const term = target!
  const width = 360
  await page.setViewportSize({ width, height: 800 })
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/admin?open=system,system.term-dates`)
  const panel = await panelRegion(page, 'Term dates')
  await expect(
    panel.getByText(/Ministry of Education circular MOE\.HQS\/3\/13\/3\/VOL I of 9 October 2025/),
  ).toBeVisible()
  await expect(panel.getByRole('heading', { name: String(term.year) })).toBeVisible()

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
  await page.goto(`${BASE}/admin?open=system,system.term-dates`)
  await expect(page.getByRole('button', { name: 'Term dates' })).toHaveCount(0)
})
