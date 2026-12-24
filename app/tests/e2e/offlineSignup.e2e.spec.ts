import { randomUUID } from 'node:crypto'
import { test, expect, type Page } from '@playwright/test'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { clearLoginTargetBudget } from '../helpers/db'
import { panelRegion } from '../helpers/manageUi'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'

// The disposable CI stack already has a second app sharing its database. That app has SMTP
// configured for this spec. On a separate test stack, point E2E_SMTP_BASE_URL at its SMTP-enabled app.
const emailedBase =
  process.env.E2E_SMTP_BASE_URL ??
  (new URL(BASE).hostname === 'lesson3-e2e' ? 'http://pdf-private:3000' : BASE)
const accountEmail = () => `${MARK.toLowerCase()}${randomUUID()}@example.test`
const password = 'account-confirmation-1234'

let fx: RoleFixture
let previousMode: boolean | null | undefined
let emails: string[]

test.beforeAll(async () => {
  fx = await setupRoleFixture()
})

test.beforeEach(async () => {
  emails = [accountEmail(), accountEmail()]
  const settings = await fx.payload.findGlobal({ slug: 'system-settings', depth: 0 })
  previousMode = settings.features?.emailConfirmation
  if (previousMode) {
    await fx.payload.updateGlobal({
      slug: 'system-settings',
      data: { features: { emailConfirmation: false } },
    })
  }
})

test.afterEach(async () => {
  if (!fx || !emails) return
  try {
    const { docs } = await fx.payload.find({
      collection: 'users',
      where: { email: { in: emails } },
      pagination: false,
      depth: 0,
    })
    const ids = new Set(docs.map(({ id }) => id))
    const { docs: jobs } = await fx.payload.find({
      collection: 'payload-jobs',
      where: { taskSlug: { equals: 'accountConfirmationEmail' } },
      pagination: false,
      depth: 0,
    })
    for (const { id, input } of jobs) {
      if (
        input &&
        typeof input === 'object' &&
        'userId' in input &&
        typeof input.userId === 'number' &&
        ids.has(input.userId)
      ) {
        await fx.payload.delete({
          collection: 'payload-jobs',
          where: { id: { equals: id } },
        })
      }
    }
    for (const user of docs) await deleteUserFixture(fx.payload, user.id)
  } finally {
    await fx.payload.updateGlobal({
      slug: 'system-settings',
      data: { features: { emailConfirmation: previousMode ?? false } },
    })
  }
})

test.afterAll(async () => {
  await fx?.teardown()
})

const signIn = async (page: Page, base: string, email: string) => {
  await clearLoginTargetBudget(fx.payload, email)
  await page.goto(`${base}/login`)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
}

for (const width of [360, 1280]) {
  for (const emailed of [false, true]) {
    test(`${emailed ? 'Emailed link' : 'Administrator approval'} at ${width}px`, async ({
      page,
      browser,
    }) => {
      // Administrator approval also opens People after the approval (issue 981), which pushed the
      // 60-second run over its limit in CI; the other long flows in this suite use 90 seconds.
      test.setTimeout(90_000)
      const base = emailed ? emailedBase : BASE
      const [email, otherEmail] = emails as [string, string]
      await page.setViewportSize({ width, height: 820 })
      const adminContext = await browser.newContext({ viewport: { width, height: 820 } })
      const admin = await adminContext.newPage()
      try {
        await loginAs(admin, fx, 'siteAdmin', { serverURL: base })
        if (emailed) {
          await admin.goto(`${base}/manage?open=system.features`)
          const setting = admin.getByLabel('New accounts are confirmed by')
          await expect(setting).toHaveValue('admin')
          await setting.selectOption({ label: 'Emailed link' })
          await admin.getByRole('button', { name: 'Save changes', exact: true }).click()
          const dialog = admin.getByRole('dialog', { name: 'Save settings' })
          await dialog.getByLabel('Your password').fill(fx.password)
          // The button changes to "Saving…" before the password check and database write finish.
          // Wait for the committed setting before opening sign-up in the other browser context.
          const saving = admin.waitForResponse(
            (response) =>
              response.url().endsWith('/system-settings/save') &&
              response.request().method() === 'POST',
          )
          await dialog.getByRole('button', { name: 'Save settings' }).click()
          const saved = await saving
          expect(saved.status()).toBe(200)
          expect(await saved.json()).toMatchObject({ features: { emailConfirmation: true } })
          await expect(dialog).toHaveCount(0)
          await expect(setting).toHaveValue('email')
        }

        await page.goto(`${base}/signup`)
        await expect(page.getByRole('tab', { name: 'Create an account' })).toHaveAttribute(
          'aria-selected',
          'true',
        )
        await expect(
          page.getByText(
            emailed
              ? /email you a link to confirm your account/
              : /Site Administrator approves your account/,
          ),
        ).toBeVisible()
        await page.getByLabel('Display name').fill(`${MARK}New teacher`)
        await page.getByLabel('Email').fill(email)
        await page.getByLabel('Password', { exact: true }).fill(password)
        await page.getByRole('button', { name: 'Create an account' }).click()
        await expect(page.getByRole('status')).toContainText(
          emailed
            ? 'No email? Ask your Site Administrator to approve your account.'
            : 'Let them know you have signed up.',
        )
        await signIn(page, base, email)
        await expect(page.locator('.login-form > .inline-error')).toContainText(
          emailed ? 'Ask your Site Administrator' : 'waiting for approval',
        )

        await createUserVerified(fx.payload, {
          name: `${MARK}Another teacher`,
          email: otherEmail,
          password,
          _verified: false,
        })
        await admin.goto(`${base}/manage`)
        await expect(
          admin.getByRole('button', { name: /^Waiting for you \([1-9]\d*\)$/ }),
        ).toHaveAttribute('aria-expanded', 'true')
        await expect(
          admin.getByRole('link', { name: /^Manage.*waiting for approval/ }),
        ).toBeVisible()

        const queue = admin.getByRole('region', { name: 'Waiting for you' })
        const first = queue.getByRole('listitem').filter({ hasText: email })
        const second = queue.getByRole('listitem').filter({ hasText: otherEmail })
        await expect(first).toContainText('New teacher')
        await expect(first.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/)
        await expect(second).toBeVisible()
        const approveSelected = queue.getByRole('button', { name: 'Approve selected' })
        const approveAll = queue.getByRole('button', { name: 'Approve all' })
        await expect(approveSelected).toBeDisabled()
        const date = (await first.locator('time').boundingBox())!
        const identity = (await first.getByText(email, { exact: true }).boundingBox())!
        if (width === 360) {
          expect(date.y).toBeGreaterThanOrEqual(identity.y + identity.height)
          const selectedButton = (await approveSelected.boundingBox())!
          const allButton = (await approveAll.boundingBox())!
          const actions = (await queue.locator('.lp-pending-approvals__actions').boundingBox())!
          expect(selectedButton.width).toBeCloseTo(actions.width, 0)
          expect(allButton.width).toBeCloseTo(actions.width, 0)
          expect(allButton.y).toBeGreaterThan(selectedButton.y)
          expect(
            await admin.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width)
        } else {
          expect(date.x).toBeGreaterThan(identity.x)
        }

        await first.getByRole('checkbox').check()
        await approveSelected.click()
        await expect(first).toHaveCount(0)
        await expect(second).toBeVisible()
        await approveAll.click()
        await expect(queue).toHaveCount(0)
        await expect(admin.locator('.app-nav__badge')).toHaveCount(0)

        if (!emailed) {
          // Issue 981: someone who signed up and was approved has no first sign-in to wait for, so
          // their People row shows the Access grid and no "hasn't signed in" notice.
          await admin.goto(`${base}/manage?open=users.accounts`)
          await admin.getByLabel('Search users by name or email').fill(email)
          const people = await panelRegion(admin, 'People')
          const row = people.locator('.lp-users__row').filter({ hasText: email })
          await row.locator('.lp-users__summary').click()
          await expect(row.locator('.lp-users__summary-meta')).not.toContainText(
            'Has not signed in',
          )
          await expect(row.getByText("hasn't signed in yet.")).toHaveCount(0)
          await expect(row.getByRole('heading', { name: 'Access', exact: true })).toBeVisible()
          if (width === 360) {
            await expect(
              row.getByText('To change this, open Manage on a computer.', { exact: true }),
            ).toBeVisible()
          } else {
            await expect(
              row.getByRole('combobox', { name: `${fx.subject.name}, Grade 12` }),
            ).toBeEnabled()
          }
        }

        await signIn(page, base, email)
        await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
        await page.getByRole('button', { name: 'Skip for now' }).click()
        await page.waitForURL(`${base}/`)
      } finally {
        await adminContext.close()
      }
    })
  }
}
