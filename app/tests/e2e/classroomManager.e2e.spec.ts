/**
 * One sign-in with Classroom Navigator, in a real browser (issue 1088;
 * docs/CLASSROOM-MANAGER-API.md §4.1 and §4.1a): choosing the app at sign-in or password setup,
 * the browser's Enter destination, and the account menu's Go to Classroom Navigator link.
 *
 * Nothing listens at `/cbe/` in CI, so the browser's trip there is answered by a stub page where the
 * browser lets it: what is checked is the address the browser asked for, which must be the same host
 * name without Lesson3's port.
 */
import { randomUUID } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { expect, test, type Page } from '@playwright/test'

import { CLASSROOM_TICK_STORAGE_KEY } from '../../src/lib/classroomManager'
import { setSchoolName } from '../../src/lib/setSchoolName'
import { newTeacherCodeExpiry, issueTeacherCode } from '../../src/lib/teacherSignIn'
import { clearLoginTargetBudget, drizzleOf } from '../helpers/db'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  setClassroomManager,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import type { User } from '../../src/payload-types'

const APP = 'Classroom Navigator'
const BUTTON = 'Go to Classroom Navigator'
const CLASSROOM = `${new URL(BASE).protocol}//${new URL(BASE).hostname}/cbe/`

let fx: RoleFixture
let originalSetting = true
const extraUsers: User[] = []

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  originalSetting = await setClassroomManager(fx.payload, true)
})

test.afterAll(async () => {
  if (!fx) return
  await setClassroomManager(fx.payload, originalSetting)
  for (const user of extraUsers) await deleteUserFixture(fx.payload, user.id).catch(() => {})
  await fx.teardown()
})

/** Answer the browser's trip to Classroom Navigator, which has no server in CI (in any tab). */
async function stubClassroomManager(page: Page) {
  await page
    .context()
    .route(`${CLASSROOM}**`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>Classroom Navigator</h1>' }),
    )
}

/**
 * The browser's next page load at Classroom Navigator's address. Waiting for the request rather
 * than the page keeps the check the same whether the stub answers it or nothing listens there at
 * all.
 */
const classroomTrip = (page: Page) =>
  page.waitForRequest((request) => request.isNavigationRequest() && request.url() === CLASSROOM)

/** A teacher still on a sign-in sheet code, and the code. */
async function pendingTeacher(): Promise<{ email: string; code: string }> {
  const user = await createUserVerified(fx.payload, {
    name: `${MARK}Code teacher`,
    email: `${MARK.toLowerCase()}code-${randomUUID()}@example.com`,
    password: `${randomUUID()}-unused`,
    firstSignInPending: true,
    teachingGridCompleted: false,
  })
  extraUsers.push(user)
  const { code } = await issueTeacherCode(
    drizzleOf(fx.payload),
    fx.payload.secret,
    { id: user.id, name: user.name, email: user.email },
    newTeacherCodeExpiry(),
  )
  await clearLoginTargetBudget(fx.payload, user.email)
  return { email: user.email, code }
}

/** Fill the sign-in form so each test can choose how to submit it. */
async function fillCredentials(page: Page, email: string, password: string) {
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
}

test.describe('Classroom Navigator is installed (the default)', () => {
  test('Payload’s timer preserves a renewed Classroom Navigator sign-in', async ({ page }) => {
    await loginAs(page, fx, 'siteAdmin')
    await page.clock.install()
    // Payload sets its logout timer only when its own first "who am I" on the page answers, after
    // the page shows. Paused before that, the timer never fires; answered after the renewal below,
    // it takes the new deadline. Either way IdleLogout alone would adopt the new one (#1131).
    const payloadKnowsDeadline = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/users/me',
    )
    // The timer is Payload's, so on a page Payload still draws: the lesson plan editor.
    const editor = `${BASE}/admin/collections/lesson-bundle-versions/${fx.version.id}`
    await page.goto(editor)
    await expect(page.getByRole('button', { name: /Account menu/ })).toBeVisible()
    await payloadKnowsDeadline

    // The context shares cookies with the editor without notifying its AuthProvider.
    const me = async () => {
      const response = await page.request.get(`${BASE}/api/users/me`)
      expect(response.ok()).toBe(true)
      return (await response.json()) as { exp: number; user: { id: number } }
    }
    const beforeRefresh = Math.floor(Date.now() / 1000)
    const original = await me()
    // Token deadlines have whole-second precision. Renew in a later second.
    await expect.poll(() => Math.floor(Date.now() / 1000)).toBeGreaterThan(beforeRefresh)
    const refresh = await page.request.post(`${BASE}/api/users/refresh-token`)
    expect(refresh.ok()).toBe(true)
    const renewed = await me()
    expect(renewed.exp).toBeGreaterThan(original.exp)

    const logouts: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/users/logout') {
        logouts.push(request.url())
      }
    })
    // Skip intermediate polls as in a suspended tab. Payload redirects on expiry even
    // when the guard suppresses the POST. IdleLogout alone would adopt the new deadline.
    // ⚑ PAUSE at the old deadline, never fastForward past it: the renewed deadline is only a
    // second or two later, and a running page clock reaches it while the test is still
    // checking, so a CORRECT logout at the renewed deadline failed this test (#1131).
    // Payload's signed-out page goes straight on to the sign-in page, which finds the live
    // sign-in and opens the editor again. Wait for each address as it happens instead of
    // polling for one that may already be gone.
    const signedOutPage = page.waitForURL(/\/admin\/logout-inactivity(?:\?|$)/, {
      waitUntil: 'commit',
    })
    await page.clock.pauseAt(original.exp * 1000 + 1)
    await signedOutPage
    await page.waitForURL(editor)
    expect(logouts).toEqual([])
    expect((await me()).user.id).toBe(fx.users.siteAdmin.id)
  })

  test('the Classroom Navigator button signs in and Enter remembers the choice', async ({
    context,
    page,
  }) => {
    await stubClassroomManager(page)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`${BASE}/login`)
    const classroom = page.getByRole('button', { name: APP, exact: true })
    const content = page.getByRole('button', { name: 'Content Manager', exact: true })
    const classroomBox = (await classroom.boundingBox())!
    const contentBox = (await content.boundingBox())!
    expect(classroomBox.width).toBeCloseTo(contentBox.width, 0)
    expect(classroomBox.y).toBe(contentBox.y)
    expect(classroomBox.x + classroomBox.width).toBeLessThan(contentBox.x)
    const teacher = fx.users.teacher
    await clearLoginTargetBudget(fx.payload, teacher.email)
    await fillCredentials(page, teacher.email, fx.password)
    const [trip] = await Promise.all([classroomTrip(page), classroom.click()])
    expect(trip.url()).toBe(CLASSROOM)

    // CI has no server at /cbe/. Start a new tab in the same context so the failed page load
    // cannot race the second sign-in, and clearing cookies leaves the remembered choice intact.
    await page.close()
    await context.clearCookies()
    const returnPage = await context.newPage()
    await returnPage.goto(`${BASE}/login`)
    await fillCredentials(returnPage, teacher.email, fx.password)
    const [rememberedTrip] = await Promise.all([
      classroomTrip(returnPage),
      returnPage.getByLabel('Password', { exact: true }).press('Enter'),
    ])
    expect(rememberedTrip.url()).toBe(CLASSROOM)
  })

  test('then=classroom makes Enter go there for this visit', async ({ page }) => {
    await stubClassroomManager(page)
    await page.goto(`${BASE}/login?then=classroom`)
    await page.evaluate((key) => localStorage.setItem(key, '0'), CLASSROOM_TICK_STORAGE_KEY)
    const teacher = fx.users.teacher
    await clearLoginTargetBudget(fx.payload, teacher.email)
    await fillCredentials(page, teacher.email, fx.password)
    const [trip] = await Promise.all([
      classroomTrip(page),
      page.getByLabel('Password', { exact: true }).press('Enter'),
    ])
    expect(trip.url()).toBe(CLASSROOM)
  })

  test('Enter uses Content Manager when it is the remembered choice', async ({ page }) => {
    await page.goto(`${BASE}/login?next=%2Fguide`)
    await page.evaluate((key) => localStorage.setItem(key, '0'), CLASSROOM_TICK_STORAGE_KEY)
    const teacher = fx.users.teacher
    await clearLoginTargetBudget(fx.payload, teacher.email)
    await fillCredentials(page, teacher.email, fx.password)
    await page.getByLabel('Password', { exact: true }).press('Enter')
    await expect(page).toHaveURL(`${BASE}/guide`)
  })

  test('at 360 × 640 the school name and both app buttons fit above the intro', async ({
    page,
  }) => {
    const { schoolName } = await fx.payload.findGlobal({
      slug: 'system-settings',
      overrideAccess: true,
    })
    await setSchoolName(fx.payload, 'Tsavo Secondary School')
    try {
      await page.setViewportSize({ width: 360, height: 640 })
      await page.goto(`${BASE}/login`)
      const school = page.getByRole('heading', { name: 'Tsavo Secondary School' })
      const panel = page.locator('.login-panel')
      const intro = page.locator('.login-intro')
      const classroom = page.getByRole('button', { name: APP, exact: true })
      const content = page.getByRole('button', { name: 'Content Manager', exact: true })
      for (const element of [
        school,
        page.getByLabel('Email'),
        page.getByLabel('Password', { exact: true }),
        classroom,
        content,
      ]) {
        await expect(element).toBeInViewport({ ratio: 1 })
      }
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
      const schoolBox = (await school.boundingBox())!
      const panelBox = (await panel.boundingBox())!
      const introBox = (await intro.boundingBox())!
      const classroomBox = (await classroom.boundingBox())!
      const contentBox = (await content.boundingBox())!
      expect(schoolBox.y + schoolBox.height).toBeLessThan(panelBox.y)
      expect(classroomBox.width).toBeCloseTo(contentBox.width, 0)
      expect(classroomBox.x).toBe(contentBox.x)
      expect(classroomBox.y + classroomBox.height).toBeLessThan(contentBox.y)
      expect(panelBox.y + panelBox.height).toBeLessThan(introBox.y)
    } finally {
      await setSchoolName(fx.payload, schoolName ?? '')
    }
  })

  test('the account menu: a blue button below the email, above Change display name, in a new tab', async ({
    page,
  }) => {
    await stubClassroomManager(page)
    await loginAs(page, fx, 'teacher')
    await page.getByRole('button', { name: 'Account menu' }).click()
    const menu = page.locator('.user-menu__dropdown')
    const button = menu.getByRole('link', { name: BUTTON })
    await expect(button).toBeVisible()
    await expect(button).toHaveClass(/\bbtn\b/)
    await expect(button).toHaveClass(/\bbtn--primary\b/)
    await expect(button).toHaveCSS('background-color', 'rgb(31, 95, 168)')
    const rows = await menu.evaluate((el) =>
      [...el.children].map((child) => ({ cls: child.className, text: child.textContent })),
    )
    const at = rows.findIndex((row) => row.cls.includes('user-menu__classroom'))
    expect(rows[at - 1]).toEqual({ cls: 'user-menu__name', text: fx.users.teacher.email })
    expect(rows[at + 1]).toEqual({ cls: 'user-menu__item', text: 'Change display name' })
    // Centred in the menu.
    const [box, row] = await Promise.all([button.boundingBox(), menu.boundingBox()])
    const centre = box!.x + box!.width / 2
    expect(Math.abs(centre - (row!.x + row!.width / 2))).toBeLessThan(2)
    // A new tab (David, 2026-12-21): this page stays where it was.
    const before = page.url()
    const [tab] = await Promise.all([page.waitForEvent('popup'), button.click()])
    await tab.waitForURL(CLASSROOM)
    expect(page.url()).toBe(before)
    await tab.close()
  })

  test('after setting a first password, Classroom Navigator opens after the teaching grid', async ({
    page,
  }) => {
    const { email, code } = await pendingTeacher()
    await stubClassroomManager(page)
    await page.goto(`${BASE}/login?then=classroom`)
    await fillCredentials(page, email, code)
    await page.getByRole('button', { name: APP, exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Choose your password' })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Confirm and go to:' })).toBeVisible()
    const password = 'my-own-password'
    await page.getByLabel('New password', { exact: true }).fill(password)
    await page.getByLabel('Confirm password', { exact: true }).fill(password)
    await page.getByRole('button', { name: APP, exact: true }).click()
    await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
    const [trip] = await Promise.all([
      classroomTrip(page),
      page.getByRole('button', { name: 'Skip for now', exact: true }).click(),
    ])
    expect(trip.url()).toBe(CLASSROOM)
  })

  test('Enter keeps the visit’s choice through a required password change', async ({ page }) => {
    const teacher = await createUserVerified(fx.payload, {
      name: `${MARK}Imported teacher`,
      email: `${MARK.toLowerCase()}imported-${randomUUID()}@example.com`,
      password: fx.password,
      teachingGridCompleted: false,
    })
    extraUsers.push(teacher)
    await drizzleOf(fx.payload).execute(
      sql`UPDATE users SET must_change_password = true WHERE id = ${teacher.id}`,
    )
    await page.goto(`${BASE}/login?then=classroom`)
    await fillCredentials(page, teacher.email, fx.password)
    await page.getByLabel('Password', { exact: true }).press('Enter')
    await expect(page).toHaveURL(`${BASE}/choose-password?then=classroom`)
    await page.getByLabel('New password', { exact: true }).fill('my-own-password')
    const confirm = page.getByLabel('Confirm password', { exact: true })
    await confirm.fill('my-own-password')
    await confirm.press('Enter')
    await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
    const [trip] = await Promise.all([
      classroomTrip(page),
      page.getByRole('button', { name: 'Skip for now', exact: true }).click(),
    ])
    expect(trip.url()).toBe(CLASSROOM)
  })
})

test.describe('Classroom Navigator is not installed', () => {
  test.beforeAll(async () => {
    await setClassroomManager(fx.payload, false)
  })
  test.afterAll(async () => {
    await setClassroomManager(fx.payload, true)
  })

  test('one Sign in button even with ?then=classroom, and no link in the account menu', async ({
    page,
  }) => {
    await page.goto(`${BASE}/login?then=classroom`)
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
    await expect(page.getByRole('button', { name: APP, exact: true })).toHaveCount(0)
    await loginAs(page, fx, 'teacher')
    await page.getByRole('button', { name: 'Account menu' }).click()
    await expect(page.locator('.user-menu__dropdown')).toBeVisible()
    await expect(page.getByText(BUTTON, { exact: true })).toHaveCount(0)
  })

  test('one Save and sign in button on the Choose your password step', async ({ page }) => {
    const { email, code } = await pendingTeacher()
    await page.goto(`${BASE}/login`)
    await fillCredentials(page, email, code)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Choose your password' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save and sign in', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: APP, exact: true })).toHaveCount(0)
  })
})
