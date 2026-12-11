import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

import { E2E_BASE as BASE, loginAs, loginUser } from '../helpers/e2e'
import { createUserVerified, MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
let biologyGrade10: number
let secondSubject: string
let thirdSubject: string
let fourthSubject: string
const extraSubjectIds: (number | string)[] = []
const extraSubjectGradeIds: (number | string)[] = []

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  const { payload } = fx
  const namePrefix = `Qa${randomUUID().slice(0, 6)}`
  const firstGrade10 = await payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 10 },
  })
  await payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Grade 10 plan`, subjectGrade: firstGrade10.id },
  })
  biologyGrade10 = firstGrade10.id
  secondSubject = `${namePrefix} Mathematics`
  const math = await payload.create({ collection: 'subjects', data: { name: secondSubject } })
  extraSubjectIds.push(math.id)
  const mathGrade = await payload.create({
    collection: 'subject-grades',
    data: { subject: math.id, grade: 12 },
  })
  extraSubjectGradeIds.push(mathGrade.id)
  thirdSubject = `${namePrefix} Physics`
  const physics = await payload.create({ collection: 'subjects', data: { name: thirdSubject } })
  extraSubjectIds.push(physics.id)
  const physicsGrade = await payload.create({
    collection: 'subject-grades',
    data: { subject: physics.id, grade: 10 },
  })
  extraSubjectGradeIds.push(physicsGrade.id)
  fourthSubject = `${namePrefix} Essential Mathematics`
  const essentialMath = await payload.create({
    collection: 'subjects',
    data: { name: fourthSubject },
  })
  extraSubjectIds.push(essentialMath.id)
  const essentialMathGrade = await payload.create({
    collection: 'subject-grades',
    data: { subject: essentialMath.id, grade: 10 },
  })
  extraSubjectGradeIds.push(essentialMathGrade.id)
})

test.afterAll(async () => {
  if (fx) {
    await fx.teardown()
    for (const id of extraSubjectGradeIds) {
      await fx.payload.delete({ collection: 'subject-grades', id, overrideAccess: true })
    }
    for (const id of extraSubjectIds) {
      await fx.payload.delete({ collection: 'subjects', id, overrideAccess: true })
    }
  }
})

for (const width of [320, 360, 1280]) {
  test(`teacher and approval grids work at ${width}px`, async ({ page, browser }) => {
    test.setTimeout(90_000)
    const height = width === 320 ? 640 : width === 360 ? 740 : 820
    const teacher = await createUserVerified(fx.payload, {
      name: `${MARK}Teacher at ${width}px`,
      email: `${MARK.toLowerCase()}${randomUUID()}@example.com`,
      password: fx.password,
      teachingGridCompleted: false,
    })
    await page.setViewportSize({ width, height })
    const adminContext = await browser.newContext({ viewport: { width, height } })
    const admin = await adminContext.newPage()
    try {
      await page.goto(`${BASE}/login?next=%2Fguide`)
      await page.getByLabel('Email', { exact: true }).fill(teacher.email)
      await page.getByLabel('Password', { exact: true }).fill(fx.password)
      await page.getByRole('button', { name: 'Sign in' }).click()

      await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      const grid = page.getByRole('table', { name: 'What you teach' })
      if (width === 320) {
        await expect(grid.locator('tbody th .teaching-grid__subject > span').first()).toHaveCSS(
          'overflow-wrap',
          'anywhere',
        )
      }
      await expect(grid.getByRole('columnheader', { name: /Grade 11 Coming later/ })).toBeVisible()
      await expect(
        grid.getByRole('row', { name: new RegExp(thirdSubject) }).getByRole('checkbox'),
      ).toHaveCount(1)
      await expect(
        grid.getByRole('checkbox', { name: `${secondSubject}, Grade 12`, exact: true }),
      ).toHaveCount(1)
      await expect(
        grid.getByRole('checkbox', { name: `${secondSubject}, Grade 10`, exact: true }),
      ).toHaveCount(0)
      const more = grid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 10` })
      const main = grid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 12` })
      await more.check()
      await main.check()
      await grid.getByRole('checkbox', { name: `${secondSubject}, Grade 12` }).check()
      await grid.getByRole('checkbox', { name: `${thirdSubject}, Grade 10` }).check()
      await grid.getByRole('checkbox', { name: `${fourthSubject}, Grade 10` }).check()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
      await page.getByRole('button', { name: 'Send request (5)' }).click()
      await page.waitForURL(`${BASE}/guide`)
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: 'Account menu' }).click()
      await page.getByRole('link', { name: 'What I teach' }).click()
      await expect(page.getByRole('table').getByText('Pending', { exact: true })).toHaveCount(5)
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
      await expect(row.getByText('5 requests', { exact: true })).toBeVisible()
      await row.getByRole('button', { name: /Review requests/ }).click()

      const review = row.getByRole('table', { name: 'Editing access requests' })
      for (const subject of [secondSubject, thirdSubject, fourthSubject]) {
        const subjectRow = review.getByRole('row', { name: new RegExp(subject) })
        await expect(subjectRow).toBeVisible()
        await expect(subjectRow.locator('th .teaching-grid__subject > span')).toHaveCSS(
          'overflow-wrap',
          'break-word',
        )
      }
      for (const subject of [thirdSubject, fourthSubject]) {
        await review.getByRole('checkbox', { name: `Select all ${subject} requests` }).uncheck()
      }
      expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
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
      await expect(row.getByText('4 requests', { exact: true })).toBeVisible()
      if (width < 1280) {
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

test('the subject admin sees a teacher’s grid request in the Manage badge and banner', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000)
  const teacher = await createUserVerified(fx.payload, {
    name: `${MARK}Grade 10 teacher`,
    email: `${MARK.toLowerCase()}${randomUUID()}@example.com`,
    password: fx.password,
    teachingGridCompleted: false,
  })
  const grade10Admin = await createUserVerified(fx.payload, {
    name: `${MARK}Grade 10 admin`,
    email: `${MARK.toLowerCase()}${randomUUID()}@example.com`,
    password: fx.password,
    assignments: [{ subjectGrade: biologyGrade10, role: 'subjectAdmin' }],
  })
  const adminContext = await browser.newContext()
  const admin = await adminContext.newPage()
  try {
    await page.goto(`${BASE}/login?next=%2Fguide`)
    await page.getByLabel('Email', { exact: true }).fill(teacher.email)
    await page.getByLabel('Password', { exact: true }).fill(fx.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    const grid = page.getByRole('table', { name: 'What you teach' })
    await grid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 10` }).check()
    await page.getByRole('button', { name: 'Send request (1)' }).click()
    await page.waitForURL(`${BASE}/guide`)

    await loginUser(admin, fx, grade10Admin)
    await admin.goto(`${BASE}/admin`)
    const manage = admin.getByRole('link', { name: 'Manage (1 waiting for approval)' })
    await expect(manage).toBeVisible()
    await expect(manage.locator('.app-nav__badge')).toHaveText('1')
    await expect(
      admin.getByRole('heading', { name: '1 editing request is waiting for your approval' }),
    ).toBeVisible()
    await admin.getByRole('link', { name: 'Review pending approvals' }).click()

    const queue = admin.getByRole('region', { name: 'Pending approvals' })
    const row = queue.getByRole('listitem').filter({ hasText: teacher.name! })
    await row.getByRole('button', { name: /Review requests/ }).click()
    await row.getByRole('button', { name: 'Approve 1', exact: true }).click()
    await expect(row).toHaveCount(0)

    await admin.goto(`${BASE}/admin`)
    await expect(admin.getByRole('heading', { name: 'Manage', level: 1 })).toBeVisible()
    await expect(admin.locator('.app-nav__badge')).toHaveCount(0)
    await expect(admin.getByRole('heading', { name: /waiting for your approval/ })).toHaveCount(0)
  } finally {
    await adminContext.close()
  }
})

test('the lesson page shows a grid request as Editing access requested until it is refused (#729)', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000)
  // On a computer: phones held upright drop the request button from the lesson page.
  await page.setViewportSize({ width: 1280, height: 820 })
  const teacher = await createUserVerified(fx.payload, {
    name: `${MARK}Teacher who asked on the grid`,
    email: `${MARK.toLowerCase()}${randomUUID()}@example.com`,
    password: fx.password,
    teachingGridCompleted: false,
  })
  const adminContext = await browser.newContext()
  const admin = await adminContext.newPage()
  try {
    await page.goto(`${BASE}/login?next=%2Fguide`)
    await page.getByLabel('Email', { exact: true }).fill(teacher.email)
    await page.getByLabel('Password', { exact: true }).fill(fx.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    // fx.plan is the fixture subject's Grade 12 plan, with an Official version.
    const grid = page.getByRole('table', { name: 'What you teach' })
    await grid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 12` }).check()
    await page.getByRole('button', { name: 'Send request (1)' }).click()
    await page.waitForURL(`${BASE}/guide`)
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')

    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    await expect(page.getByRole('button', { name: 'Editing access requested' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Request editing access' })).toHaveCount(0)

    await loginAs(admin, fx, 'siteAdmin')
    await admin.goto(`${BASE}/admin?open=users&at=users`)
    const queue = admin.getByRole('region', { name: 'Pending approvals' })
    const row = queue.getByRole('listitem').filter({ hasText: teacher.email })
    await row.getByRole('button', { name: /Review requests/ }).click()
    await row.getByRole('button', { name: 'Refuse all' }).click()
    await expect(row).toHaveCount(0)

    await page.reload()
    await expect(page.getByRole('button', { name: 'Request editing access' })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Editing access requested' })).toHaveCount(0)
  } finally {
    await adminContext.close()
  }
})
