import { expect, test } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
test.beforeAll(async () => {
  fx = await setupRoleFixture()
})
test.afterAll(async () => {
  await fx?.teardown()
})

const candidate = {
  id: 'a'.repeat(64),
  source: 'usb',
  version: 'v1.3',
  at: '2026-12-14T12:00:00Z',
  bytes: 800_000_000,
}
const verificationId = '11111111-1111-1111-1111-111111111111'
const runId = '22222222-2222-2222-2222-222222222222'

for (const [width, result] of [
  [360, 'updated'],
  [1280, 'updated'],
  [360, 'went-back'],
] as const) {
  test(`USB update shows ${result} after restarting at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const expectFits = async () =>
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    await loginAs(page, fx, 'siteAdmin')
    let step: 'ready' | 'verified' | 'running' | 'restarting' | 'done' = 'ready'
    await page.route('**/api/update-control/status', async (route) => {
      if (step === 'restarting') return route.fulfill({ status: 503 })
      const activity =
        step === 'ready'
          ? undefined
          : {
              id: step === 'verified' ? verificationId : runId,
              job: step === 'verified' ? 'verify' : 'update',
              phase: step === 'running' ? 'backup' : 'checking',
              source: 'usb',
              from: 'v1.2',
              to: 'v1.3',
              target: candidate.id,
              actor: 'Site administrator',
              at: candidate.at,
              result: step === 'verified' ? 'verified' : step === 'done' ? result : 'running',
            }
      return route.fulfill({
        json: {
          installed: step === 'done' && result === 'updated' ? 'v1.3' : 'v1.2',
          freeBytes: 20_000_000_000,
          backupsOK: true,
          busy: step === 'running',
          activity,
          past: step === 'done' ? [activity] : [],
        },
      })
    })
    await page.route('**/api/update-control/run', async (route) => {
      const job = route.request().postDataJSON()
      if (job.job === 'find') return route.fulfill({ json: { candidates: [candidate] } })
      if (job.job === 'verify') {
        step = 'verified'
        return route.fulfill({ status: 202, json: { id: verificationId } })
      }
      expect(job).toMatchObject({
        job: 'update',
        id: candidate.id,
        password: fx.password,
        from: 'v1.2',
      })
      step = 'running'
      return route.fulfill({ status: 202, json: { id: runId } })
    })
    await page.goto(`${BASE}/manage?open=system.update`)
    await page.getByRole('link', { name: 'Open update', exact: true }).click()
    await expect(page).toHaveURL(`${BASE}/update`)
    await expect(page.getByText('Installed version v1.2', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Update files')).toBeVisible()
    await expectFits()
    await page.getByRole('button', { name: 'Look for updates' }).click()
    await page.getByRole('button', { name: 'Update to v1.3…' }).click()
    const heading = page.getByRole('heading', { name: 'Update to v1.3?' })
    const confirmation = page.locator('section').filter({ has: heading })
    await expect(heading).toBeVisible()
    await expect(confirmation.getByText('Ask teachers to save their work first.')).toBeVisible()
    await expect(confirmation.getByText('Signed by ARES.', { exact: true })).toBeVisible()
    // Cancel is a standard button: 38px with 15px text on a computer, 44px high on a phone (issue 1225).
    const cancel = confirmation.getByRole('button', { name: 'Cancel' })
    await expect(cancel).toHaveCSS('font-size', '15px')
    expect((await cancel.boundingBox())!.height).toBeCloseTo(width > 640 ? 38 : 44, 0)
    await expectFits()
    await page.getByLabel('Sign-in password').fill(fx.password)
    await page.getByRole('button', { name: 'Start update' }).click()
    await expect(page.getByRole('list', { name: 'Update progress' })).toBeVisible()
    step = 'restarting'
    await expect(
      page.getByText('Content Manager is restarting. This page reloads by itself.'),
    ).toBeVisible()
    // Through the old address, which a build restored by Go back still serves (issue 885).
    const reconnect = page.waitForRequest(`${BASE}/update-lesson3`)
    const reload = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
    step = 'done'
    await reconnect
    await reload
    await expect(page).toHaveURL(`${BASE}/update`)
    const message =
      result === 'updated'
        ? 'Updated to v1.3.'
        : 'Version v1.3 did not start. Content Manager went back to v1.2. Nothing was lost.'
    await expect(page.getByRole('status').filter({ hasText: message })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Past updates' })).toBeVisible()
    await expectFits()
  })
}

test('deliberate go back warns about lost work and recognizes an earlier release', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 900 })
  await loginAs(page, fx, 'siteAdmin')
  const confirmation = 'b'.repeat(64)
  const previous = { version: 'v1.2', at: candidate.at, confirmation }
  let rolledBack = false
  await page.route('**/login', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<p class="app-version">Version 1.2</p>',
    }),
  )
  await page.route('**/api/update-control/status', (route) =>
    rolledBack
      ? route.fulfill({ status: 404 })
      : route.fulfill({
          json: {
            installed: 'v1.3',
            freeBytes: 20_000_000_000,
            backupsOK: true,
            busy: false,
            previous,
            past: [],
          },
        }),
  )
  await page.route('**/api/update-control/run', async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      job: 'go-back',
      from: 'v1.3',
      confirmation,
      typed: 'GO BACK',
      password: fx.password,
    })
    await route.fulfill({ status: 202, json: { id: runId } })
    rolledBack = true
  })
  // The old address still works: old links and bookmarks land on /update (issue 885).
  await page.goto(`${BASE}/update-lesson3`)
  await expect(page).toHaveURL(`${BASE}/update`)
  await page.getByRole('button', { name: 'Go back to version v1.2' }).click()
  await expect(page.getByText(/work saved since the update.*will be lost/i)).toBeVisible()
  await page.getByLabel('Sign-in password').fill(fx.password)
  await page.getByLabel('Type GO BACK').fill('GO BACK')
  const sent = page.waitForResponse('**/api/update-control/run')
  await page.getByRole('button', { name: 'Go back', exact: true }).click()
  expect((await sent).status()).toBe(202)
  await expect(page.getByRole('status')).toHaveText('Content Manager went back to v1.2.')
})
