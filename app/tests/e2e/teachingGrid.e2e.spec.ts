import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { createUserVerified, MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
let secondSubject: string
let thirdSubject: string

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  const { payload } = fx
  const firstGrade10 = await payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 10 },
  })
  await payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Grade 10 plan`, subjectGrade: firstGrade10.id },
  })
  secondSubject = `${MARK}Math`
  const math = await payload.create({ collection: 'subjects', data: { name: secondSubject } })
  await payload.create({
    collection: 'subject-grades',
    data: { subject: math.id, grade: 12 },
  })
  thirdSubject = `${MARK}Physics`
  await payload.create({ collection: 'subjects', data: { name: thirdSubject } })
})

test.afterAll(async () => {
  await fx?.teardown()
})

for (const width of [360, 1280]) {
  test(`teacher and approval grids work at ${width}px`, async ({ page, browser }) => {
    test.setTimeout(90_000)
    const teacher = await createUserVerified(fx.payload, {
      name: `${MARK}Teacher at ${width}px`,
      email: `${MARK.toLowerCase()}${randomUUID()}@example.com`,
      password: fx.password,
      teachingGridCompleted: false,
    })
    await page.setViewportSize({ width, height: 820 })
    const adminContext = await browser.newContext({ viewport: { width, height: 820 } })
    const admin = await adminContext.newPage()
    try {
      await page.goto(`${BASE}/login?next=%2Fguide`)
      await page.getByLabel('Email', { exact: true }).fill(teacher.email)
      await page.getByLabel('Password', { exact: true }).fill(fx.password)
      await page.getByRole('button', { name: 'Sign in' }).click()

      await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      const grid = page.getByRole('table', { name: 'What you teach' })
      await expect(grid.getByRole('columnheader', { name: /Grade 11 Coming later/ })).toBeVisible()
      await expect(
        grid.getByRole('row', { name: new RegExp(thirdSubject) }).getByRole('checkbox'),
      ).toHaveCount(0)
      await expect(grid.getByRole('checkbox', { name: `${secondSubject}, Grade 10` })).toHaveCount(
        0,
      )
      const more = grid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 10` })
      const main = grid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 12` })
      await more.check()
      await main.check()
      await grid.getByRole('checkbox', { name: `${secondSubject}, Grade 12` }).check()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
      await page.getByRole('button', { name: 'Send request (3)' }).click()
      await page.waitForURL(`${BASE}/guide`)
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: 'Account menu' }).click()
      await page.getByRole('link', { name: 'What I teach' }).click()
      await expect(page.getByRole('table').getByText('Pending', { exact: true })).toHaveCount(3)
      await page.context().clearCookies()
      await page.goto(`${BASE}/login`)
      await page.getByLabel('Email', { exact: true }).fill(teacher.email)
      await page.getByLabel('Password', { exact: true }).fill(fx.password)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await page.waitForURL(`${BASE}/`)

      await loginAs(admin, fx, 'siteAdmin')
      await admin.goto(`${BASE}/admin?open=users&at=users`)
      const queue = admin.getByRole('region', { name: 'Pending approvals' })
      const row = queue.getByRole('listitem').filter({ hasText: teacher.email })
      await expect(row.getByText('3 requests', { exact: true })).toBeVisible()
      await row.getByRole('button', { name: /Review requests/ }).click()

      const review = row.getByRole('table', { name: 'Editing access requests' })
      const biology = review.getByRole('checkbox', {
        name: `Select all ${fx.subject.name} requests`,
      })
      const grade12 = review.getByRole('checkbox', { name: 'Select all Grade 12 requests' })
      await expect(biology).toBeChecked()
      await expect(grade12).toBeChecked()
      await review
        .getByRole('checkbox', { name: `${fx.subject.name}, Grade 12`, exact: true })
        .uncheck()
      await expect(biology).toHaveJSProperty('indeterminate', true)
      await expect(grade12).toHaveJSProperty('indeterminate', true)
      await grade12.check()
      await expect(biology).toBeChecked()
      await biology.uncheck()
      await expect(grade12).toHaveJSProperty('indeterminate', true)
      expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )

      await row.getByRole('button', { name: 'Approve 1', exact: true }).click()
      await expect(row.getByText('2 requests', { exact: true })).toBeVisible()
      if (width === 360) {
        await row.getByRole('checkbox', { name: new RegExp(teacher.name) }).check()
        await queue.getByRole('button', { name: 'Approve selected' }).click()
      } else {
        await row.getByRole('button', { name: 'Refuse all' }).click()
      }
      await expect(row).toHaveCount(0)
    } finally {
      await adminContext.close()
    }
  })
}
