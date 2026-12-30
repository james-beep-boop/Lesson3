/**
 * Manage → Recently deleted as a table: tick and restore, a section for a refusal, and
 * the two-line rows on a phone.
 */
import { expect, test, type Page } from '@playwright/test'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq } from 'payload'

import { drizzleOf } from '../helpers/db'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { createVersionFixture, MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { panelRegion } from '../helpers/manageUi'

let fx: RoleFixture

test.beforeAll(async () => {
  fx = await setupRoleFixture()
})

test.afterAll(async () => {
  if (!fx) return
  await fx.teardown()
  await drizzleOf(fx.payload).execute(
    sql`DELETE FROM recently_deleted WHERE subject_grade = ${fx.subjectGrade.id}`,
  )
})

const createPlan = (title: string) =>
  fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}${title}`, subjectGrade: fx.subjectGrade.id },
  })

const createVersion = (planId: number, semver: string) =>
  createVersionFixture(fx.payload, { planId, subjectGradeId: fx.subjectGrade.id, semver })

async function remove(collection: 'lesson-plans' | 'lesson-bundle-versions', id: number) {
  const req = await createLocalReq(
    { user: { ...fx.users.siteAdmin, collection: 'users' } },
    fx.payload,
  )
  await fx.payload.delete({ collection, id, req })
}

/** The panel, showing only this run's items. */
async function openRecentlyDeleted(page: Page, search: string) {
  await page.goto(`${BASE}/manage?open=recently-deleted`)
  const panel = await panelRegion(page, 'Recently deleted')
  await panel.getByRole('searchbox').fill(search)
  return panel
}

test('restores the ticked items and leaves the third', async ({ page }) => {
  const first = await createPlan('Tick one')
  const second = await createPlan('Tick two')
  const version = await createVersion(fx.plan.id, '7.1.0')
  await remove('lesson-plans', first.id)
  await remove('lesson-plans', second.id)
  await remove('lesson-bundle-versions', version.id)

  await loginAs(page, fx, 'siteAdmin')
  const panel = await openRecentlyDeleted(page, MARK)
  const plans = panel.getByRole('table', { name: 'Lesson plans' })
  const row = (title: string) => plans.getByRole('row').filter({ hasText: title })
  await expect(row(first.title)).toContainText('Whole plan (0 versions)')
  await expect(row(version.title)).toContainText('Version 7.1.0')

  await plans.getByLabel(`Select deleted ${first.title}`).check()
  await plans.getByLabel(`Select deleted ${version.title} version 7.1.0`).check()
  await expect(panel.getByText('2 selected')).toBeVisible()
  await panel.getByRole('button', { name: 'Restore selected (2)' }).click()
  await expect(panel.getByText('Restored 2 items.')).toBeVisible()
  await expect(row(first.title)).toHaveCount(0)
  await expect(row(version.title)).toHaveCount(0)
  await expect(row(second.title)).toBeVisible()

  const live = async (collection: 'lesson-plans' | 'lesson-bundle-versions', id: number) =>
    (await fx.payload.count({ collection, where: { id: { equals: id } } })).totalDocs
  expect(await live('lesson-plans', first.id)).toBe(1)
  expect(await live('lesson-bundle-versions', version.id)).toBe(1)
  expect(await live('lesson-plans', second.id)).toBe(0)
})

test('moves a refused restore to a section at the bottom', async ({ page }) => {
  // The version cannot come back before its plan does, which the list does not know in advance.
  const plan = await createPlan('Refused parent')
  const version = await createVersion(plan.id, '7.2.0')
  await remove('lesson-bundle-versions', version.id)
  await remove('lesson-plans', plan.id)

  await loginAs(page, fx, 'siteAdmin')
  const panel = await openRecentlyDeleted(page, version.title)
  const pick = panel.getByLabel(`Select deleted ${version.title} version 7.2.0`)
  await pick.check()
  await panel.getByRole('button', { name: 'Restore selected (1)' }).click()
  const reason = "Can't restore: Restore the lesson plan first"
  await expect(panel.getByRole('heading', { name: `${reason} (1)` })).toBeVisible()
  const blocked = panel.getByRole('table', { name: reason })
  await expect(blocked.getByRole('rowheader', { name: version.title })).toBeVisible()
  await expect(blocked.getByRole('checkbox')).toHaveCount(0)
  await expect(panel.getByRole('alert')).toHaveCount(0)
})

test('at 360px each row is two lines and nothing scrolls sideways', async ({ page }) => {
  const plan = await createPlan('A long title for a phone, Cell Structure and Specialisation')
  await remove('lesson-plans', plan.id)

  await page.setViewportSize({ width: 360, height: 800 })
  await loginAs(page, fx, 'siteAdmin')
  const panel = await openRecentlyDeleted(page, plan.title)
  const row = panel.locator('tbody tr')
  await expect(row).toHaveCount(1)
  await expect(panel.locator('thead')).toBeHidden()
  // Measured together: the page is still scrolling smoothly to the search box, so boxes read one by
  // one are from different scroll positions.
  const [tick, title, detail] = await row.evaluate((tr) =>
    ['input[type=checkbox]', 'th', '.list-table__detail'].map((part) => {
      const { left, right, top, bottom } = tr.querySelector(part)!.getBoundingClientRect()
      return { left, right, top, bottom }
    }),
  )
  expect(tick.right).toBeLessThanOrEqual(title.left)
  expect(detail.top).toBeGreaterThanOrEqual(title.bottom - 1)
  await row.getByRole('checkbox').check()
  await expect(panel.getByRole('button', { name: 'Restore selected (1)' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})
