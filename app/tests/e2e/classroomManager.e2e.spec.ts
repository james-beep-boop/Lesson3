/**
 * One sign-in with Classroom Navigator, in a real browser (issue 1088;
 * docs/CLASSROOM-MANAGER-API.md §4.1 and §4.1a): the sign-in page's tick box and the account menu's
 * Go to Classroom Navigator button, greyed out for an account still on a sign-in sheet code, and
 * both gone when "Classroom Navigator is installed on this server" is off.
 *
 * Nothing listens at `/cbe/` in CI, so the browser's trip there is answered by a stub page where the
 * browser lets it: what is checked is the address the browser asked for, which must be the same host
 * name without Lesson3's port.
 */
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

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

const TICK = 'Go to Classroom Navigator after signing in'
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

/** Sign in at the sign-in page, without waiting for any particular page afterwards. */
async function submitSignIn(page: Page, email: string, password: string) {
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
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

  test('the tick box: below the password, remembered, and it goes to /cbe/ on this host', async ({
    page,
  }) => {
    await stubClassroomManager(page)
    await page.goto(`${BASE}/login`)
    const tick = page.getByRole('checkbox', { name: TICK })
    await expect(tick).toBeVisible()
    await expect(tick).toBeEnabled()
    await expect(tick).not.toBeChecked()
    await tick.check()
    // Remembered in this browser.
    await page.reload()
    await expect(tick).toBeChecked()

    const teacher = fx.users.teacher
    await clearLoginTargetBudget(fx.payload, teacher.email)
    const trip = classroomTrip(page)
    await submitSignIn(page, teacher.email, fx.password)
    expect((await trip).url()).toBe(CLASSROOM)
  })

  test('?then=classroom ticks the box', async ({ page }) => {
    await page.goto(`${BASE}/login?then=classroom`)
    await expect(page.getByRole('checkbox', { name: TICK })).toBeChecked()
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

  test('greyed out for someone still on a sign-in sheet code', async ({ page }) => {
    const { email, code } = await pendingTeacher()
    await page.goto(`${BASE}/login?then=classroom`)
    await submitSignIn(page, email, code)
    await expect(page.getByRole('heading', { name: 'Choose your password' })).toBeVisible()
    const tick = page.getByRole('checkbox', { name: TICK })
    await expect(tick).toBeVisible()
    await expect(tick).toBeDisabled()
    await expect(tick).not.toBeChecked()
    await expect(
      page.getByText('You can use this after you have chosen your password and signed in.'),
    ).toBeVisible()
  })
})

test.describe('Classroom Navigator is not installed', () => {
  test.beforeAll(async () => {
    await setClassroomManager(fx.payload, false)
  })
  test.afterAll(async () => {
    await setClassroomManager(fx.payload, true)
  })

  test('no tick box, even with ?then=classroom, and no button in the account menu', async ({
    page,
  }) => {
    await page.goto(`${BASE}/login?then=classroom`)
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
    await expect(page.getByText(TICK)).toHaveCount(0)
    await loginAs(page, fx, 'teacher')
    await page.getByRole('button', { name: 'Account menu' }).click()
    await expect(page.locator('.user-menu__dropdown')).toBeVisible()
    await expect(page.getByText(BUTTON, { exact: true })).toHaveCount(0)
  })

  test('no tick box on the Choose your password step either', async ({ page }) => {
    const { email, code } = await pendingTeacher()
    await page.goto(`${BASE}/login`)
    await submitSignIn(page, email, code)
    await expect(page.getByRole('heading', { name: 'Choose your password' })).toBeVisible()
    await expect(page.getByText(TICK)).toHaveCount(0)
  })
})
