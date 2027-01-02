import { test, expect, type Locator, type Page } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { panelRegion } from '../helpers/manageUi'
import { setOnlineSchool, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

// The whole browser backup setup (#829) against the stubbed host socket
// (tests/fixtures/backup-job-socket.mjs), including the printable recovery sheet.
let fx: RoleFixture
test.beforeAll(async () => {
  fx = await setupRoleFixture()
})
test.afterAll(async () => {
  if (fx) {
    await fx.payload.delete({
      collection: 'backup-jobs',
      where: { actorId: { equals: fx.users.siteAdmin.id } },
    })
    await fx.teardown()
  }
})

const noSideScroll = async (page: Page, width: number) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)

async function sameRow(...buttons: Locator[]) {
  const boxes = await Promise.all(buttons.map((button) => button.boundingBox()))
  expect(boxes.every((box) => box !== null)).toBe(true)
  expect(new Set(boxes.map((box) => box?.y)).size).toBe(1)
}

test('off-site backup is offered only to Online schools at 360px', async ({ page }) => {
  const previous = await setOnlineSchool(fx.payload, false)
  try {
    await page.setViewportSize({ width: 360, height: 900 })
    await loginAs(page, fx, 'siteAdmin')
    const address = `${BASE}/manage?open=system,system.backups`
    const name = 'Also back up to kenyalessons.org (off-site)'
    await page.goto(address)
    let backups = await panelRegion(page, 'Backups')
    await expect(backups.getByRole('button', { name })).toHaveCount(0)
    await expect(backups.getByRole('button', { name: 'Set up backups' })).toBeVisible()

    await setOnlineSchool(fx.payload, true)
    await page.goto(address)
    backups = await panelRegion(page, 'Backups')
    await backups.getByRole('button', { name }).click()
    await backups.getByLabel('One-time code from ARES').fill('a'.repeat(43))
    await backups.getByRole('button', { name: 'Start off-site backup' }).click()
    await expect(backups.getByRole('progressbar', { name: 'Off-site upload' })).toBeVisible()
    await expect(backups.getByText(/1\.7 GB, about \d+ minutes/)).toBeVisible()
    await expect(backups.getByText('The off-site copy is ready.')).toBeVisible()
    await noSideScroll(page, 360)
  } finally {
    await setOnlineSchool(fx.payload, previous)
  }
})

const words = 'cactus-hazard-tumble-ninth'
const folder = '/media/school/SCHOOL BACKUP/lesson3-backups'

const waitForJobResponse = (page: Page, job: 'setup-start' | 'sheet-shown') =>
  page.waitForResponse(
    (response) =>
      response.url() === `${BASE}/api/backup-control/run` &&
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.job === job,
  )

/**
 * The host stub keeps one recovery sheet pending for the whole run. A test that failed after setup
 * finished (before its sheet was shown) would leave it pending, and every later test would then find
 * "sheet" where it expects "new". So each test first reports any pending sheet as shown; with none
 * pending the host answers "refused", which is harmless.
 */
async function clearPendingSheet(page: Page) {
  await page.request.post(`${BASE}/api/backup-control/run`, { data: { job: 'sheet-shown' } })
}

async function openSetup(page: Page, state: 'new' | 'sheet' = 'new') {
  await page.goto(`${BASE}/manage?open=system,system.backups`)
  const panel = await panelRegion(page, 'Backups')
  const setup = panel.getByRole('button', { name: 'Set up backups' })
  const backUp = panel.getByRole('button', { name: /Back up now|Back up to USB/ })
  const choose = panel.getByRole('button', { name: 'Choose a backup' })
  await expect(choose).toBeVisible()
  if (page.viewportSize()?.width === 1280) await sameRow(setup, backUp, choose)
  const started = waitForJobResponse(page, 'setup-start')
  await setup.click()
  await expect(backUp).toHaveCount(0)
  await expect(choose).toHaveCount(0)
  const response = await started
  expect(response.status()).toBe(200)
  expect((await response.json()).setup?.state).toBe(state)
  return panel
}

/** Leaving by `leave` (Back, a link) asks first; saying no keeps this page and what it shows. */
async function stayOnLeave(page: Page, leave: () => Promise<unknown>) {
  const at = page.url()
  const asked = page.waitForEvent('dialog')
  const left = leave()
  const question = await asked
  expect(question.type()).toBe('confirm')
  expect(question.message()).toContain('Leave this page?')
  await question.dismiss()
  await left
  expect(page.url()).toBe(at)
}

/** Closing the sheet always asks: saying no keeps it, saying yes closes it for good. */
async function closeSheet(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Recovery sheet' })
  page.once('dialog', (confirm) => void confirm.dismiss())
  await dialog.getByRole('button', { name: 'Close sheet' }).click()
  await expect(dialog.getByRole('region', { name: 'Recovery sheet' })).toBeVisible()
  page.once('dialog', (confirm) => void confirm.accept())
  await dialog.getByRole('button', { name: 'Close sheet' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(words)).toHaveCount(0)
}

for (const width of [360, 1280]) {
  test(`set up backups from Manage at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await loginAs(page, fx, 'siteAdmin')
    await clearPendingSheet(page)
    const panel = await openSetup(page)

    const usb = panel.getByRole('radio', { name: /USB drive SCHOOL BACKUP · 31\.5 GB free/ })
    await expect(usb).toBeChecked()
    await expect(panel.getByRole('radio', { name: 'No USB drive yet: disk only' })).toBeVisible()
    await sameRow(
      panel.getByRole('button', { name: 'Continue', exact: true }),
      panel.getByRole('button', { name: 'Look again' }),
      panel.getByRole('button', { name: 'Cancel', exact: true }),
    )
    await noSideScroll(page, width)
    await panel.getByRole('button', { name: 'Continue' }).click()

    const shown = panel.getByTestId('suggested-password')
    await expect(shown).toHaveText('cactus-hazard-tumble-ninth')
    await expect(panel.getByText('Write this on paper.')).toBeVisible()
    await noSideScroll(page, width)
    await panel.getByRole('button', { name: 'I have written it down' }).click()
    await expect(shown).toBeHidden()

    const typed = panel.getByLabel('Type the backup password from your paper')
    await typed.fill('cactus-hazard-tumble-nine')
    await panel.getByRole('button', { name: 'Set up backups' }).click()
    await expect(panel.getByText(/does not match the password shown before/)).toBeVisible()
    await typed.fill('cactus-hazard-tumble-ninth')
    const shownOnScreen = waitForJobResponse(page, 'sheet-shown')
    await panel.getByRole('button', { name: 'Set up backups' }).click()
    await expect(
      panel.getByText(
        /Starting backup setup|Making the school recovery key|Making the first backup/,
      ),
    ).toBeVisible()
    // A link inside the app asks before leaving while setup runs (or once the sheet is open).
    await stayOnLeave(page, () =>
      page.evaluate(() => {
        const link = document.createElement('a')
        link.href = '/'
        link.textContent = 'Home'
        document.body.append(link)
        link.click()
        link.remove()
      }),
    )

    const dialog = page.getByRole('dialog', { name: 'Recovery sheet' })
    const sheet = dialog.getByRole('region', { name: 'Recovery sheet' })
    await expect(sheet).toContainText(words)
    await expect(sheet).toContainText(folder)
    await expect(sheet).toContainText('/var/lib/lesson3-backups')
    await expect(sheet.getByRole('listitem')).toHaveCount(3)
    // A drive name with spaces still restores: the folder is linked to a short name first.
    await expect(sheet).toContainText(`ln -sfn '${folder}' /tmp/lesson3-backups`)
    await expect(sheet).toContainText('--local-file /tmp/lesson3-backups/daily/')
    await noSideScroll(page, width)
    // The socket fixture leaves the sheet pending until the browser reports that it was painted.
    expect(await (await shownOnScreen).json()).toMatchObject({ result: 'set-up' })

    // On paper only the sheet appears.
    await page.emulateMedia({ media: 'print' })
    await expect(sheet).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Print recovery sheet' })).toBeHidden()
    await expect(page.getByRole('heading', { name: 'Recent backup jobs' })).toBeHidden()
    await page.emulateMedia({ media: 'screen' })

    // The browser's Back button asks before the only on-screen copy goes, and again on a second try.
    for (let attempt = 0; attempt < 2; attempt++) {
      await stayOnLeave(page, () => page.evaluate(() => window.history.back()))
      await expect(sheet).toContainText(words)
    }

    // The print dialog may have been cancelled (no printer), so closing still asks first.
    await page.evaluate(() => {
      window.print = () => {}
    })
    await dialog.getByRole('button', { name: 'Print recovery sheet' }).click()
    await closeSheet(page)

    await expect(panel.getByText('Backups are set up.', { exact: true })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Choose a backup' })).toBeVisible()
    const time = panel.getByLabel('Backup time')
    await expect(time).toHaveValue('02:00')
    await time.fill('06:30')
    await panel.getByRole('button', { name: 'Save backup time' }).click()
    await expect(panel.getByText('Backup time saved.')).toBeVisible()
    await noSideScroll(page, width)
  })
}

test('a page closed while setup finished shows the sheet after the paper password', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 360, height: 900 })
  await loginAs(page, fx, 'siteAdmin')
  await clearPendingSheet(page)
  let panel = await openSetup(page)
  await panel.getByRole('button', { name: 'Continue' }).click()
  await panel.getByRole('button', { name: 'I have written it down' }).click()
  await panel.getByLabel('Type the backup password from your paper').fill(words)
  await panel.getByRole('button', { name: 'Set up backups' }).click()
  await expect(
    panel.getByText(/Making the school recovery key|Making the first backup/),
  ).toBeVisible()

  // The phone is closed. The server finishes setup without it.
  const later = await context.newPage()
  await page.close()
  await later.setViewportSize({ width: 360, height: 900 })
  await expect
    .poll(
      async () =>
        (await (await later.request.get(`${BASE}/api/backup-control/recent`)).json()).jobs[0]
          ?.result,
      { timeout: 15_000 },
    )
    .toBe('set-up')

  panel = await openSetup(later, 'sheet')
  await expect(panel.getByText(/Backups were set up while this page was closed/)).toBeVisible()
  await expect(later.getByTestId('suggested-password')).toHaveCount(0)
  const typed = panel.getByLabel('Type the backup password from your paper')
  await typed.fill('another-paper-password')
  await panel.getByRole('button', { name: 'Show recovery sheet' }).click()
  await expect(
    panel.getByRole('status').filter({ hasText: /does not open the school key/ }),
  ).toBeVisible()
  await expect(later.getByRole('dialog', { name: 'Recovery sheet' })).toHaveCount(0)

  await panel.getByRole('button', { name: 'Set up backups' }).click()
  await panel.getByLabel('Type the backup password from your paper').fill(words)
  const shownOnScreen = waitForJobResponse(later, 'sheet-shown')
  await panel.getByRole('button', { name: 'Show recovery sheet' }).click()
  const sheet = later.getByRole('dialog', { name: 'Recovery sheet' }).getByRole('region')
  await expect(sheet).toContainText(words)
  await expect(sheet).toContainText(folder)
  await noSideScroll(later, 360)
  expect(await (await shownOnScreen).json()).toMatchObject({ result: 'set-up' })
  await closeSheet(later)
  await expect(panel.getByText('Backups are set up.', { exact: true })).toBeVisible()
})
