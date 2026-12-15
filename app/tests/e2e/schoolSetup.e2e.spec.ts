import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config'
import type { OnlineCheck } from '../../src/ingest/schoolSetup/onlineRelease'
import { clearLoginTargetBudget } from '../helpers/db'
import { E2E_BASE } from '../helpers/e2e'
import { deleteUserFixture, MARK, MARK_BASE, purgeMarked } from '../helpers/fixtures'
import { expectGapUnderLabel } from '../helpers/labelGap'
import { setupReleaseFixture, setupZipFixture } from '../helpers/setupZip'

for (const width of [360, 1280]) {
  test(`sets up a school from a ${width}px browser`, async ({ page }, testInfo) => {
    test.setTimeout(120_000)
    const payload = await getPayload({ config })
    // Match the shared fixture's crash recovery before testing the actual empty installation.
    await purgeMarked(payload, MARK_BASE)
    expect(
      await payload.count({ collection: 'users' }),
      'Requires a disposable, empty test database',
    ).toMatchObject({ totalDocs: 0 })
    const original = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
    const email = `school-setup-${width}-${Date.now()}@example.test`
    const teacher = `school-teacher-${width}-${Date.now()}@example.test`
    const noOverflow = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
    const password = 'School setup browser password!'
    try {
      await page.setViewportSize({ width, height: 850 })
      await page.goto(`${E2E_BASE}/login`)
      const heading = page.getByRole('heading', { name: 'Set up this school', exact: true })
      await expect(heading).toBeVisible()
      const form = page.getByRole('region', { name: 'Set up this school' }).locator('form')
      const box = (await form.boundingBox())!
      const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth)
      expect(box.width).toBeLessThanOrEqual(520)
      expect(box.x + box.width / 2).toBeCloseTo(viewportWidth / 2, 0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewportWidth)

      await page.getByLabel('School name', { exact: true }).fill('Kisumu School')
      await page.getByLabel('ARES school code', { exact: true }).fill('ares-s0035')
      await expect(form.getByRole('status')).toHaveText('✓ Looks right (ARES-S and 4 numbers)')
      await page.getByLabel('Your name', { exact: true }).fill(`${MARK} Site Administrator`)
      await page.getByLabel('Email address', { exact: true }).fill(email)
      await page.getByLabel('Password', { exact: true }).fill(password)
      await page.getByLabel('Password again', { exact: true }).fill(password)
      await page.getByRole('button', { name: 'Set up this school', exact: true }).click()
      await expect(page).toHaveURL(/\/setup\/?$/)
      await expect(
        page.getByRole('heading', { name: 'Teaching materials', exact: true }),
      ).toBeVisible()
      await expect(page.getByRole('checkbox', { name: 'Already on this server' })).toBeChecked()
      let online: OnlineCheck = { state: 'offline', message: 'No internet right now.' }
      await page.route('**/api/setup', (route) =>
        route.request().method() === 'POST' &&
        route.request().postDataJSON().action === 'online-check'
          ? route.fulfill({ json: online })
          : route.continue(),
      )
      await page.getByRole('button', { name: 'Check online' }).click()
      await expect(page.getByText('No internet right now.')).toBeVisible()
      await expect(page.getByRole('link', { name: /download on Kenya Lessons/ })).toHaveAttribute(
        'href',
        'https://kenyalessons.org/teaching-materials/',
      )
      await expect(page.getByText('(uses your data)', { exact: true })).toBeVisible()
      await noOverflow()
      const sha256 = 'a'.repeat(64)
      const onlineRelease = {
        id: 'Grade 10',
        date: '2026-12-12',
        size: 1_700_000_000,
        sha256,
        url: `https://kenyalessons.org/teaching-materials/ares-2026-12-12-${sha256}.zip`,
      }
      online = { state: 'offline', message: 'No internet right now.', release: onlineRelease }
      await page.getByRole('button', { name: 'Check online' }).click()
      await expect(page.getByRole('link', { name: 'Download from Kenya Lessons' })).toHaveAttribute(
        'href',
        onlineRelease.url,
      )
      await expect(
        page.getByText('(1700 MB when last checked, uses your data)', { exact: true }),
      ).toBeVisible()
      online = { state: 'available', release: onlineRelease }
      await page.getByRole('button', { name: 'Check online' }).click()
      await expect(page.getByRole('button', { name: 'Download and add as a source' })).toBeEnabled()
      await noOverflow()
      const release = setupReleaseFixture()
      release.plan.META.subject = `Biology ${MARK}`
      release.plan.META.titleDoc = `${MARK} school setup`
      const zip = await setupZipFixture(
        [{ path: 'plan.json', data: release.plan, kind: 'lesson-plan' }],
        '2026-12-01',
      )
      await page.getByLabel('Choose a ZIP on this phone or computer').setInputFiles({
        name: 'school-teaching-materials.zip',
        mimeType: 'application/zip',
        buffer: zip,
      })
      await expect(
        page.getByRole('checkbox', { name: 'school-teaching-materials.zip' }),
      ).toBeChecked()
      await noOverflow()
      // #888: replacing materials asks for the password. This new school replaces nothing, so the
      // review is told it does, to check the gap under the password's label at both widths. The
      // server decides for itself when it sends the files, so the extra password changes nothing.
      await page.route('**/api/setup', async (route) => {
        const sent = route.request().method() === 'POST' && route.request().postDataJSON()
        if (sent?.action !== 'preview' || !sent.selected) return route.fallback()
        const response = await route.fetch()
        await route.fulfill({
          response,
          json: { ...(await response.json()), requiresPassword: true },
        })
      })
      await page.getByRole('button', { name: 'See what this school will get' }).click()
      await expect(page.getByRole('heading', { name: 'What this school will get' })).toBeVisible()
      const currentPassword = page.getByLabel('Enter your current password to replace files.', {
        exact: true,
      })
      await expectGapUnderLabel(currentPassword, testInfo, 'setup', [
        ...[360, 1280].filter((other) => other !== width),
        width,
      ])
      await currentPassword.fill(password)
      await expect(page.getByText('1 from school-teaching-materials.zip')).toBeVisible()
      await expect(
        page.getByRole('heading', { name: 'Lesson plans without presentations' }),
      ).toBeVisible()
      await noOverflow()

      const queued = page.waitForResponse(
        (response) =>
          response.url() === `${E2E_BASE}/api/setup` && response.request().method() === 'POST',
      )
      await page.getByRole('button', { name: 'Use these' }).click()
      expect((await queued).status(), 'School setup queued the selected ZIP').toBe(202)
      await page.getByLabel('Teacher CSV file').setInputFiles({
        name: 'teachers.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(`First name,Last name,Email\n${MARK},Akinyi,${teacher}\n`),
      })
      await page.getByRole('button', { name: 'Add teachers' }).click()
      await expect(page.getByRole('button', { name: 'Print sign-in sheet' })).toBeVisible()
      await noOverflow()
      page.once('dialog', (dialog) => dialog.accept())
      await page.getByRole('button', { name: 'Close sheet' }).click()
      await page.getByRole('button', { name: 'Continue to backups' }).click()
      await expect(page.getByRole('heading', { name: 'Backups', exact: true })).toBeVisible()
      await expect(page.getByText('USB backup', { exact: true })).toBeVisible()
      await noOverflow()
      await page.getByRole('button', { name: 'Finish setup' }).click()
      await expect(page.getByRole('heading', { name: 'School setup is done' })).toBeVisible()
      await expect(page.getByText('ARES-S0035', { exact: true })).toBeVisible()
      await expect(page.getByText('1', { exact: true })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Teaching materials ready' })).toBeVisible({
        timeout: 60_000,
      })
      await noOverflow()

      await page.getByRole('link', { name: 'Go to Manage' }).click()
      await expect(page.getByRole('heading', { name: 'Manage', exact: true })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Set up this school' })).toHaveCount(0)
    } finally {
      const { docs } = await payload.find({
        collection: 'users',
        where: { email: { equals: email } },
      })
      if (docs[0]) {
        const {
          schoolName,
          aresSchoolCode,
          setupBy,
          setupAt,
          setupFinishedAt,
          setupMaterialsJobId,
          setupMaterialsSkipped,
          setupPreparation,
          setupTeachersAdded,
        } = original
        await payload.updateGlobal({
          slug: 'system-settings',
          data: {
            schoolName: schoolName ?? null,
            aresSchoolCode: aresSchoolCode ?? null,
            setupBy: setupBy ?? null,
            setupAt: setupAt ?? null,
            setupFinishedAt: setupFinishedAt ?? null,
            setupMaterialsJobId: setupMaterialsJobId ?? null,
            setupMaterialsSkipped: setupMaterialsSkipped ?? false,
            setupPreparation: setupPreparation ?? null,
            setupTeachersAdded: setupTeachersAdded ?? null,
          },
        })
        await deleteUserFixture(payload, docs[0].id)
      }
      await purgeMarked(payload, MARK)
      await clearLoginTargetBudget(payload, email)
    }
  })
}
