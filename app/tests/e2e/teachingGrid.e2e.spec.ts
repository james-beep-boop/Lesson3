import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

import { E2E_BASE as BASE, loginAs, loginUser } from '../helpers/e2e'
import {
  clearHeldItems,
  createUserVerified,
  MARK,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'

let fx: RoleFixture
let biologyGrade10: number
let chemistryGrade10: number
let secondSubject: string
let thirdSubject: string
let fourthSubject: string
let noGradeSubject: string
const extraSubjectIds: (number | string)[] = []
const extraSubjectGradeIds: number[] = []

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
  const mathWithoutPlan = await payload.create({
    collection: 'subject-grades',
    data: { subject: math.id, grade: 10 },
  })
  extraSubjectGradeIds.push(mathWithoutPlan.id)
  thirdSubject = `${namePrefix} Chemistry`
  const chemistry = await payload.create({ collection: 'subjects', data: { name: thirdSubject } })
  extraSubjectIds.push(chemistry.id)
  const chemistryGrade = await payload.create({
    collection: 'subject-grades',
    data: { subject: chemistry.id, grade: 10 },
  })
  chemistryGrade10 = chemistryGrade.id
  extraSubjectGradeIds.push(chemistryGrade.id)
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
  for (const grade of [mathGrade, chemistryGrade, essentialMathGrade]) {
    await payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Grid plan ${grade.id}`, subjectGrade: grade.id },
    })
  }
  // A subject with no Grade 10-12 subject-grade is not a row in either grid (#856).
  noGradeSubject = `${namePrefix} No Grades`
  const noGrades = await payload.create({ collection: 'subjects', data: { name: noGradeSubject } })
  extraSubjectIds.push(noGrades.id)
})

test.afterAll(async () => {
  if (fx) {
    await fx.teardown()
    await clearHeldItems(fx.payload, extraSubjectGradeIds)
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
      await page.getByRole('button', { name: 'Content Manager', exact: true }).click()

      await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      const grid = page.getByRole('table', { name: 'What you teach' })
      await expect(grid.getByRole('columnheader', { name: 'Grade', exact: true })).toBeVisible()
      const laterGrade = grid.getByRole('columnheader', { name: '11', exact: true })
      const hiddenNote = page.getByText('Grade 11 is hidden here until its lesson plans arrive.', {
        exact: true,
      })
      if (width <= 640) {
        await expect(laterGrade).toBeHidden()
        await expect(hiddenNote).toBeVisible()
      } else {
        await expect(laterGrade).toHaveClass(/teaching-grid__later/)
        await expect(laterGrade).toBeVisible()
        await expect(hiddenNote).toBeHidden()
      }
      expect(await grid.locator('..').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await expect(
        grid.getByRole('row', { name: new RegExp(thirdSubject) }).getByRole('checkbox'),
      ).toHaveCount(1)
      await expect(
        grid.getByRole('checkbox', { name: `${secondSubject}, Grade 12`, exact: true }),
      ).toHaveCount(1)
      await expect(
        grid.getByRole('checkbox', { name: `${secondSubject}, Grade 10`, exact: true }),
      ).toHaveCount(0)
      await expect(grid.getByRole('row', { name: new RegExp(noGradeSubject) })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Skip for now' })).toBeVisible()
      await expect(
        page.getByRole('button', { name: 'Message the Site Administrator' }),
      ).toBeVisible()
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
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      const editingGrid = page.getByRole('table', { name: 'Subjects you can ask to help edit' })
      await expect(editingGrid.getByRole('checkbox')).toHaveCount(5)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Ask for editing access (0)' })).toBeDisabled()
      for (const checkbox of await editingGrid.getByRole('checkbox').all()) await checkbox.check()
      await page.getByRole('button', { name: 'Ask for editing access (5)' }).click()
      await page.waitForURL(`${BASE}/guide`)
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: 'Account menu' }).click()
      await page.locator('.user-menu__dropdown').getByRole('link', { name: 'What I teach' }).click()
      await expect(grid.getByRole('checkbox', { checked: true })).toHaveCount(5)
      await page.context().clearCookies()
      await page.goto(`${BASE}/login`)
      await page.getByLabel('Email', { exact: true }).fill(teacher.email)
      await page.getByLabel('Password', { exact: true }).fill(fx.password)
      await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
      await page.waitForURL(`${BASE}/`)

      await loginAs(admin, fx, 'siteAdmin')
      await admin.goto(`${BASE}/manage?open=users&at=users`)
      const queue = admin.getByRole('region', { name: 'Waiting for you' })
      const row = queue.getByRole('listitem').filter({ hasText: teacher.email })
      await expect(row.getByText('5 requests', { exact: true })).toBeVisible()
      await row.getByRole('button', { name: /Review requests/ }).click()

      const review = row.getByRole('table', { name: 'Editing access requests' })
      await expect(review.getByRole('row', { name: new RegExp(noGradeSubject) })).toHaveCount(0)
      await expect(review.getByRole('columnheader', { name: 'Grade', exact: true })).toBeVisible()
      const reviewNote = row.getByText('Grade 11 is hidden here until its lesson plans arrive.', {
        exact: true,
      })
      if (width <= 640) await expect(reviewNote).toBeVisible()
      else await expect(reviewNote).toBeHidden()
      if (width >= 360) {
        await expect
          .poll(() => review.locator('..').evaluate((el) => el.scrollWidth - el.clientWidth), {
            message: 'Waiting for you fits its panel without horizontal scroll',
          })
          .toBeLessThanOrEqual(0)
      }
      for (const subject of [secondSubject, thirdSubject, fourthSubject]) {
        const subjectRow = review.getByRole('row', { name: new RegExp(subject) })
        await expect(subjectRow).toBeVisible()
        await expect(subjectRow.locator('th .teaching-grid__subject > span')).toHaveCSS(
          'overflow-wrap',
          'normal',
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

test('teaching Biology and Chemistry makes only the chosen Biology request visible to its administrator', async ({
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
    await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
    const grid = page.getByRole('table', { name: 'What you teach' })
    await grid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 10` }).check()
    await grid.getByRole('checkbox', { name: `${thirdSubject}, Grade 10` }).check()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: 'Would you also like to help edit?' }),
    ).toBeVisible()
    const editingGrid = page.getByRole('table', { name: 'Subjects you can ask to help edit' })
    await expect(editingGrid.getByRole('checkbox')).toHaveCount(2)
    await expect(
      editingGrid.getByRole('checkbox', { name: `${thirdSubject}, Grade 10` }),
    ).not.toBeChecked()
    await expect(
      editingGrid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 10` }),
    ).not.toBeChecked()
    expect(await requestScopes(teacher.id)).toEqual([])
    await editingGrid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 10` }).check()
    await page.getByRole('button', { name: 'Ask for editing access (1)' }).click()
    await page.waitForURL(`${BASE}/guide`)
    expect(await requestScopes(teacher.id)).toEqual([biologyGrade10])

    await loginUser(admin, fx, grade10Admin)
    await admin.goto(`${BASE}/manage`)
    const manage = admin.getByRole('link', { name: 'Manage (1 waiting for approval)' })
    await expect(manage).toBeVisible()
    await expect(manage.locator('.app-nav__badge')).toHaveText('1')
    await expect(
      admin.getByRole('button', { name: 'Waiting for you (1)', exact: true }),
    ).toHaveAttribute('aria-expanded', 'true')

    const queue = admin.getByRole('region', { name: 'Waiting for you' })
    const row = queue.getByRole('listitem').filter({ hasText: teacher.name! })
    await row.getByRole('button', { name: /Review requests/ }).click()
    await expect(row.getByRole('checkbox', { name: `${fx.subject.name}, Grade 10` })).toBeChecked()
    await row.getByRole('button', { name: 'Approve 1', exact: true }).click()
    await expect(row).toHaveCount(0)

    await admin.goto(`${BASE}/manage`)
    await expect(admin.getByRole('heading', { name: 'Manage', level: 1 })).toBeVisible()
    await expect(admin.locator('.app-nav__badge')).toHaveCount(0)
    await expect(admin.getByRole('heading', { name: /^Waiting for you/ })).toHaveCount(0)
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
    await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
    // fx.plan is the fixture subject's Grade 12 plan, with an Official version.
    const grid = page.getByRole('table', { name: 'What you teach' })
    await grid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 12` }).check()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page
      .getByRole('table', { name: 'Subjects you can ask to help edit' })
      .getByRole('checkbox', { name: `${fx.subject.name}, Grade 12` })
      .check()
    await page.getByRole('button', { name: 'Ask for editing access (1)' }).click()
    await page.waitForURL(`${BASE}/guide`)
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')

    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    const request = page.locator('.lesson-editing-request')
    await expect(request.getByRole('status')).toHaveText('Editing access requested')
    await expect(request.getByRole('button')).toHaveCount(0)

    await loginAs(admin, fx, 'siteAdmin')
    await admin.goto(`${BASE}/manage?open=users&at=users`)
    const queue = admin.getByRole('region', { name: 'Waiting for you' })
    const row = queue.getByRole('listitem').filter({ hasText: teacher.email })
    await row.getByRole('button', { name: /Review requests/ }).click()
    await row.getByRole('button', { name: 'Refuse all' }).click()
    await expect(row).toHaveCount(0)

    await page.reload()
    await expect(request.getByRole('button', { name: 'Ask for editing access' })).toBeEnabled()
    await expect(request.getByText('Editing access requested')).toHaveCount(0)
  } finally {
    await adminContext.close()
  }
})

/** Sign a new teacher in at /login?next=/guide, which opens What do you teach? first. */
async function firstSignIn(page: Page, label: string) {
  const teacher = await createUserVerified(fx.payload, {
    name: `${MARK}${label}`,
    email: `${MARK.toLowerCase()}${randomUUID()}@example.com`,
    password: fx.password,
    teachingGridCompleted: false,
  })
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.goto(`${BASE}/login?next=%2Fguide`)
  await page.getByLabel('Email', { exact: true }).fill(teacher.email)
  await page.getByLabel('Password', { exact: true }).fill(fx.password)
  await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
  return teacher
}

async function requestScopes(requester: number) {
  const { docs } = await fx.payload.find({
    collection: 'editing-access-requests',
    where: { requester: { equals: requester } },
    pagination: false,
    depth: 0,
  })
  return docs.map(({ subjectGrade }) => subjectGrade)
}

test('No thanks keeps saved subjects and sends no requests', async ({ page }) => {
  const teacher = await firstSignIn(page, 'Teacher who saves subjects')
  const grid = page.getByRole('table', { name: 'What you teach' })
  await grid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 10` }).check()
  await grid.getByRole('checkbox', { name: `${thirdSubject}, Grade 10` }).check()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page
    .getByRole('table', { name: 'Subjects you can ask to help edit' })
    .getByRole('checkbox', { name: `${thirdSubject}, Grade 10` })
    .check()
  await page.getByRole('button', { name: 'No thanks' }).click()
  await page.waitForURL(`${BASE}/guide`)
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await requestScopes(teacher.id)).toEqual([])
  expect(
    (await fx.payload.findByID({ collection: 'users', id: teacher.id, depth: 0 })).teaches,
  ).toEqual([biologyGrade10, chemistryGrade10])
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.locator('.user-menu__dropdown').getByRole('link', { name: 'What I teach' }).click()
  await expect(grid.getByRole('checkbox', { name: `${fx.subject.name}, Grade 10` })).toBeChecked()
  await expect(grid.getByRole('checkbox', { name: `${thirdSubject}, Grade 10` })).toBeChecked()
})

test('Skip for now finishes the first-sign-in step and opens the next page (#856)', async ({
  page,
}) => {
  const teacher = await firstSignIn(page, 'Teacher who skips')
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await page.waitForURL(`${BASE}/guide`)
  const stored = await fx.payload.findByID({ collection: 'users', id: teacher.id, depth: 0 })
  expect(stored.teachingGridCompleted).toBe(true)
})

test('Message the Site Administrator reaches every Site administrator’s inbox, from the teacher (#856)', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000)
  // Two Site administrators at least, so a send that reaches only the first one fails (#856).
  const secondAdmin = await createUserVerified(fx.payload, {
    name: `${MARK}Second Site administrator`,
    email: `${MARK.toLowerCase()}second-admin-${randomUUID()}@example.com`,
    password: fx.password,
    roles: ['siteAdmin'],
  })
  const teacher = await firstSignIn(page, 'Teacher of Agriculture')
  const note = `${MARK}I also teach Agriculture, Grade 11. ${randomUUID()}`
  await page.getByRole('button', { name: 'Message the Site Administrator' }).click()
  await page.getByLabel('Message to the Site Administrator').fill(note)
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('Your message was sent to the Site Administrator.')).toBeVisible()
  // Still on the page: sending a message does not finish the first-sign-in step.
  await expect(page.getByRole('button', { name: 'Skip for now' })).toBeVisible()

  const { docs: siteAdmins } = await fx.payload.find({
    collection: 'users',
    where: { roles: { contains: 'siteAdmin' } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  const { docs: sent } = await fx.payload.find({
    collection: 'messages',
    where: { body: { equals: note } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  expect(new Set(sent.map(({ recipient }) => recipient))).toEqual(
    new Set(siteAdmins.map(({ id }) => id)),
  )
  for (const message of sent) expect(message.sender).toBe(teacher.id)

  expect(sent.map(({ recipient }) => recipient)).toEqual(
    expect.arrayContaining([fx.users.siteAdmin.id, secondAdmin.id]),
  )

  // Each Site administrator sees the note in their own inbox, from the teacher.
  for (const recipient of [fx.users.siteAdmin, secondAdmin]) {
    const adminContext = await browser.newContext({ viewport: { width: 1280, height: 820 } })
    const admin = await adminContext.newPage()
    try {
      await loginUser(admin, fx, recipient)
      await admin.goto(`${BASE}/messages`)
      const message = admin
        .getByRole('region', { name: 'Inbox' })
        .getByRole('listitem')
        .filter({ hasText: note })
      await expect(message).toHaveCount(1)
      await expect(message.locator('.msg-meta')).toContainText(`From ${teacher.name}`)
    } finally {
      await adminContext.close()
    }
  }
})

test('a Site administrator has no What I teach, and the page says so (#856)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/guide`)
  await page.getByRole('button', { name: 'Account menu' }).click()
  const menu = page.locator('.user-menu__dropdown')
  await expect(menu.getByRole('link', { name: 'Messages' })).toBeVisible()
  await expect(menu.getByRole('link', { name: 'What I teach' })).toHaveCount(0)

  await page.goto(`${BASE}/what-i-teach`)
  await expect(
    page.getByText('As Site Administrator you can already edit everything.'),
  ).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  await page.getByRole('link', { name: 'Continue' }).click()
  await page.waitForURL(`${BASE}/`)
})

test('a Subject-grade administrator keeps What I teach and the grid (#856)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await loginAs(page, fx, 'subjectAdmin')
  await page.goto(`${BASE}/guide`)
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page.locator('.user-menu__dropdown').getByRole('link', { name: 'What I teach' }).click()
  await expect(page.getByRole('table', { name: 'What you teach' })).toBeVisible()
})

test('a teacher can save subjects they can already edit and goes straight to the library', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  const { docs: grades } = await fx.payload.find({
    collection: 'subject-grades',
    where: { grade: { in: [10, 11, 12] } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  const teacher = await createUserVerified(fx.payload, {
    name: `${MARK}Teacher who can edit everything`,
    email: `${MARK.toLowerCase()}${randomUUID()}@example.com`,
    password: fx.password,
    teachingGridCompleted: false,
    assignments: grades.map(({ id }) => ({ subjectGrade: id, role: 'editor' as const })),
  })
  await loginUser(page, fx, teacher)
  await page.goto(`${BASE}/what-i-teach`)
  await expect(page.getByRole('table', { name: 'What you teach' })).toBeVisible()
  await page.getByRole('checkbox', { name: `${fx.subject.name}, Grade 10` }).check()
  await expect(page.getByRole('button', { name: 'Message the Site Administrator' })).toBeVisible()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForURL(`${BASE}/`)
  const stored = await fx.payload.findByID({ collection: 'users', id: teacher.id, depth: 0 })
  expect(stored.teachingGridCompleted).toBe(true)
  expect(stored.teaches).toEqual([biologyGrade10])
  expect(await requestScopes(teacher.id)).toEqual([])
})
