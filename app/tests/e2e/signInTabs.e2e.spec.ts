/**
 * The sign-in page's two tabs, Sign in | Create an account, end to end (issue 672).
 *
 * A new teacher tried to sign in before having an account and was told only "Invalid email or
 * password". Now both choices are tabs, `/signup` opens the second one, and a failed sign-in points to
 * Create an account in words that are the same whether or not the email has an account.
 */
import { randomUUID } from 'node:crypto'
import { test, expect, type Page } from '@playwright/test'

import { E2E_BASE as BASE } from '../helpers/e2e'
import { clearLoginTargetBudget } from '../helpers/db'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
const unknownEmail = `${MARK.toLowerCase()}${randomUUID()}_no-account@example.com`

test.beforeAll(async () => {
  fx = await setupRoleFixture()
})

test.afterAll(async () => {
  if (!fx) return
  try {
    await clearLoginTargetBudget(fx.payload, fx.users.teacher.email)
    await clearLoginTargetBudget(fx.payload, unknownEmail)
  } finally {
    await fx.teardown()
  }
})

const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true })

/** The form's own message box, not `getByRole('alert')`: Next.js's route announcer is also an alert. */
const failedSignIn = async (page: Page, email: string) => {
  await clearLoginTargetBudget(fx.payload, email)
  await page.goto(`${BASE}/login`)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill('not-the-password-672')
  await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
  const box = page.locator('.login-failed')
  await expect(box).toBeVisible()
  await expect(box).toHaveAttribute('role', 'alert')
  return box
}

test('/login opens on Sign in and /signup opens on Create an account', async ({ page }) => {
  await page.goto(`${BASE}/login`)
  await expect(page.getByRole('tablist')).toHaveText('Sign inCreate an account')
  await expect(tab(page, 'Sign in')).toHaveAttribute('aria-selected', 'true')
  await expect(tab(page, 'Create an account')).toHaveAttribute('aria-selected', 'false')
  await expect(page.getByRole('tabpanel', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeVisible()
  await expect(page.getByRole('link', { name: /sign up/i })).toHaveCount(0)

  await page.goto(`${BASE}/signup`)
  await expect(page).toHaveURL(`${BASE}/login?tab=create`)
  await expect(tab(page, 'Create an account')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tabpanel', { name: 'Create an account' })).toBeVisible()
  await expect(page.getByLabel('Display name')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create an account' })).toBeVisible()
})

test('a wrong password and an unknown email get the identical message', async ({ page }) => {
  const wrongPassword = await (await failedSignIn(page, fx.users.teacher.email)).innerText()
  const unknown = await (await failedSignIn(page, unknownEmail)).innerText()
  expect(unknown).toBe(wrongPassword)
  expect(unknown).toContain('We couldn’t sign you in with that email and password.')
  expect(unknown).toContain('Check them and try again.')
  expect(unknown).toContain('New here? Create an account.')
})

test('"Create an account" in that message switches tabs and keeps the email', async ({ page }) => {
  const box = await failedSignIn(page, unknownEmail)
  await box.getByRole('button', { name: 'Create an account' }).click()
  await expect(tab(page, 'Create an account')).toHaveAttribute('aria-selected', 'true')
  await expect(tab(page, 'Create an account')).toBeFocused()
  await expect(page.getByLabel('Email')).toHaveValue(unknownEmail)
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('')
  // The email travels in client state only, never in the address bar.
  expect(page.url()).toBe(`${BASE}/login`)
})

test('Left and Right arrow keys move between the tabs', async ({ page }) => {
  await page.goto(`${BASE}/login`)
  await tab(page, 'Sign in').focus()
  await page.keyboard.press('ArrowRight')
  await expect(tab(page, 'Create an account')).toBeFocused()
  await expect(tab(page, 'Create an account')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByLabel('Display name')).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(tab(page, 'Sign in')).toBeFocused()
  await expect(tab(page, 'Sign in')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByLabel('Display name')).toHaveCount(0)
})

test('the default approval note shows on the Create an account tab', async ({ page }) => {
  await page.goto(`${BASE}/login`)
  await expect(page.getByText(/Site Administrator approves your account/)).toHaveCount(0)
  await tab(page, 'Create an account').click()
  const paragraphs = page.locator('.login-panel .login-note')
  await expect(paragraphs).toHaveCount(2)
  await expect(paragraphs.nth(0)).toHaveText(
    "After you sign up, your school's Site Administrator approves your account.",
  )
  await expect(paragraphs.nth(1)).toHaveText(
    'Use an email address you will remember. You will need it to sign in.',
  )
})

test('at 1280px the school identity and panel stay top-aligned when switching tabs; at 390px the intro follows the panel', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`${BASE}/login`)

  const identity = page.locator('.login-identity')
  const intro = page.locator('.login-intro')
  const panel = page.locator('.login-panel')
  const initialIntroY = (await identity.boundingBox())!.y
  const initialPanelY = (await panel.boundingBox())!.y
  expect(Math.abs(initialIntroY - initialPanelY)).toBeLessThanOrEqual(1)

  await tab(page, 'Create an account').click()
  const createIntroY = (await identity.boundingBox())!.y
  const createPanelY = (await panel.boundingBox())!.y
  expect(Math.abs(createIntroY - createPanelY)).toBeLessThanOrEqual(1)
  expect(Math.abs(createIntroY - initialIntroY)).toBeLessThanOrEqual(1)
  expect(Math.abs(createPanelY - initialPanelY)).toBeLessThanOrEqual(1)

  await tab(page, 'Sign in').click()
  const signInIntroY = (await identity.boundingBox())!.y
  const signInPanelY = (await panel.boundingBox())!.y
  expect(Math.abs(signInIntroY - signInPanelY)).toBeLessThanOrEqual(1)
  expect(Math.abs(signInIntroY - initialIntroY)).toBeLessThanOrEqual(1)
  expect(Math.abs(signInPanelY - initialPanelY)).toBeLessThanOrEqual(1)

  await page.setViewportSize({ width: 390, height: 844 })
  const phoneIntro = (await intro.boundingBox())!
  const phonePanel = (await panel.boundingBox())!
  expect(phoneIntro.y).toBeGreaterThan(phonePanel.y + phonePanel.height)
  expect(phoneIntro.width).toBeGreaterThan(0)
  expect(phonePanel.width).toBeGreaterThan(0)
})

test('at 320px both tab labels fit on one line, and the tabs are 44px tap targets', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto(`${BASE}/login`)
  const strip = (await page.getByRole('tablist').boundingBox())!
  for (const name of ['Sign in', 'Create an account']) {
    const box = await tab(page, name).boundingBox()
    expect(box!.height, `${name} tap target`).toBeGreaterThanOrEqual(44)
    // One line: no wrapping, and the label is not cut off.
    expect(
      await tab(page, name).evaluate((el) => el.scrollWidth <= el.clientWidth),
      `${name} fits`,
    ).toBe(true)
    // Inside the strip: a label too long for it would push its tab out past the strip's edge.
    expect(box!.x + box!.width, `${name} inside the strip`).toBeLessThanOrEqual(
      strip.x + strip.width,
    )
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('at 320px the "Create an account" switch in a failed sign-in is a 44px tap target', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 })
  const box = await failedSignIn(page, unknownEmail)
  const target = (await box.getByRole('button', { name: 'Create an account' }).boundingBox())!
  expect(target.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})
