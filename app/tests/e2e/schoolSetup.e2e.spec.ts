import { expect, test } from '@playwright/test'
import { getPayload } from 'payload'

import config from '../../src/payload.config'
import type { OnlineCheck } from '../../src/ingest/schoolSetup/onlineRelease'
import { clearLoginTargetBudget } from '../helpers/db'
import { linkIsLoopback } from '../../src/lib/emailLinkBase'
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

      // Offline or Online school comes first (issue 897): two large buttons and nothing else,
      // side by side on a computer and stacked on a phone.
      const offline = page.getByRole('button', { name: /^Offline school setup/ })
      const online = page.getByRole('button', { name: /^Online school setup/ })
      await expect(offline).toContainText('No internet at the school, or only now and then')
      await expect(online).toContainText('The school has its own internet connection')
      await expect(page.getByLabel('School name', { exact: true })).toBeHidden()
      const [first, second] = [(await offline.boundingBox())!, (await online.boundingBox())!]
      if (width === 360) expect(second.y).toBeGreaterThanOrEqual(first.y + first.height)
      else expect(second.y).toBeCloseTo(first.y, 0)
      await noOverflow()
      await offline.click()
      await expect(page.getByText('Offline school setup ·')).toBeVisible()
      // Change keeps what was already typed.
      await page.getByLabel('School name', { exact: true }).fill('Kisumu School')
      await page.getByRole('button', { name: 'Change', exact: true }).click()
      await expect(page.getByLabel('School name', { exact: true })).toBeHidden()
      await online.click()
      await expect(page.getByText('Online school setup ·')).toBeVisible()
      await expect(page.getByLabel('School name', { exact: true })).toHaveValue('Kisumu School')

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
      const afterFirstStep = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
      expect(afterFirstStep.features?.onlineSchool).toBe(true)
      // Issue 979: the address setup was opened at, unless no other device can open it.
      expect(afterFirstStep.schoolAddress ?? null).toBe(
        linkIsLoopback(E2E_BASE) ? null : new URL(E2E_BASE).origin,
      )
      // An Offline school is not offered the online check (issue 897).
      const setOnlineSchool = async (onlineSchool: boolean) => {
        const { features } = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
        await payload.updateGlobal({
          slug: 'system-settings',
          data: { features: { ...features, onlineSchool } },
        })
      }
      await setOnlineSchool(false)
      await page.reload()
      await expect(page.getByRole('heading', { name: 'Add more', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Check online' })).toHaveCount(0)
      // David: an Offline school still gets the ZIP on a phone with mobile data.
      await expect(
        page.getByRole('link', { name: 'See the ZIP size and download on Kenya Lessons' }),
      ).toHaveAttribute('href', 'https://kenyalessons.org/teaching-materials/')
      await noOverflow()
      await setOnlineSchool(true)
      await page.reload()
      await expect(page.getByRole('button', { name: 'Check online' })).toBeVisible()
      const noInternet = "Couldn't reach the internet today."
      let onlineCheck: OnlineCheck = { state: 'offline', message: noInternet }
      await page.route('**/api/setup', (route) =>
        route.request().method() === 'POST' &&
        route.request().postDataJSON().action === 'online-check'
          ? route.fulfill({ json: onlineCheck })
          : route.continue(),
      )
      await page.getByRole('button', { name: 'Check online' }).click()
      await expect(page.getByText(noInternet)).toBeVisible()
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
      onlineCheck = {
        state: 'offline',
        message: `Last checked 3 days ago. ${noInternet}`,
        release: onlineRelease,
      }
      await page.getByRole('button', { name: 'Check online' }).click()
      await expect(page.getByRole('link', { name: 'Download from Kenya Lessons' })).toHaveAttribute(
        'href',
        onlineRelease.url,
      )
      await expect(
        page.getByText('(1700 MB when last checked, uses your data)', { exact: true }),
      ).toBeVisible()
      onlineCheck = { state: 'available', release: onlineRelease }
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
      await expect(page.getByRole('heading', { name: 'Teachers', exact: true })).toBeVisible()
      await expect(page.getByLabel('First name', { exact: true })).toHaveCount(3)
      await expect(page.getByRole('button', { name: 'Remove person 1' })).toHaveCSS(
        'white-space',
        'nowrap',
      )
      await noOverflow()
      if (width === 360) {
        await page.getByLabel('First name', { exact: true }).first().fill(MARK)
        await page.getByLabel('Last name', { exact: true }).first().fill('Akinyi')
        await page.getByLabel('Email', { exact: true }).first().fill(teacher)
      } else {
        await page.getByLabel('Or choose a file').setInputFiles({
          name: 'teachers.csv',
          mimeType: 'text/csv',
          buffer: Buffer.from(`First name,Last name,Email\n${MARK},Akinyi,${teacher}\n`),
        })
      }
      await page.getByRole('button', { name: 'Add people', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Print sign-in sheet' })).toBeVisible()
      await expect(page.getByRole('dialog', { name: 'Teacher sign-in sheet' })).toContainText(
        teacher,
      )
      await noOverflow()
      page.once('dialog', (dialog) => dialog.accept())
      await page.getByRole('button', { name: 'Close sheet' }).click()
      await expect(
        page.getByText('Added 1 person: 0 ready to use, 1 with a sign-in code. 0 not added.'),
      ).toBeVisible()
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
      await expect(page.getByRole('link', { name: 'Set up school', exact: true })).toHaveCount(0)
    } finally {
      const { docs } = await payload.find({
        collection: 'users',
        where: { email: { equals: email } },
      })
      if (docs[0]) {
        const {
          schoolName,
          schoolAddress,
          aresSchoolCode,
          setupBy,
          setupAt,
          setupFinishedAt,
          setupMaterialsJobId,
          setupMaterialsSkipped,
          setupPreparation,
          setupTeachersAdded,
          features,
        } = original
        await payload.updateGlobal({
          slug: 'system-settings',
          data: {
            features,
            schoolName: schoolName ?? null,
            schoolAddress: schoolAddress ?? null,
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

/**
 * Issue 979: the first step stores the address the page was opened at as the school address for
 * teachers, unless it is a loopback one. Each address is reached by forwarding its requests to the
 * test server, so both cases run whatever `E2E_BASE` is.
 */
for (const [origin, stored] of [
  ['http://localhost:3000', null],
  ['http://ares-school.test:3001', 'http://ares-school.test:3001'],
] as const) {
  test(`setup's first step from ${origin} stores ${stored ?? 'no school address'}`, async ({
    page,
  }) => {
    test.setTimeout(60_000)
    const payload = await getPayload({ config })
    await purgeMarked(payload, MARK_BASE)
    expect(
      await payload.count({ collection: 'users' }),
      'Requires a disposable, empty test database',
    ).toMatchObject({ totalDocs: 0 })
    const original = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
    expect(original.schoolAddress ?? null, 'starts with no school address').toBeNull()
    const email = `school-address-${Date.now()}@example.test`
    const password = 'School setup browser password!'
    if (origin !== new URL(E2E_BASE).origin) {
      await page.route(`${origin}/**`, async (route) =>
        route.fulfill({
          response: await route.fetch({
            url: route.request().url().replace(origin, E2E_BASE),
            maxRedirects: 0,
          }),
        }),
      )
    }
    try {
      await page.goto(`${origin}/login`)
      await page.getByRole('button', { name: /^Offline school setup/ }).click()
      await page.getByLabel('School name', { exact: true }).fill('Kisumu School')
      await page.getByLabel('ARES school code', { exact: true }).fill('ares-s0035')
      await page.getByLabel('Your name', { exact: true }).fill(`${MARK} Site Administrator`)
      await page.getByLabel('Email address', { exact: true }).fill(email)
      await page.getByLabel('Password', { exact: true }).fill(password)
      await page.getByLabel('Password again', { exact: true }).fill(password)
      const registered = page.waitForResponse((response) =>
        response.url().endsWith('/api/users/first-register'),
      )
      await page.getByRole('button', { name: 'Set up this school', exact: true }).click()
      expect((await registered).status()).toBe(200)
      const settings = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
      expect(settings.schoolAddress ?? null).toBe(stored)
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      const { docs } = await payload.find({
        collection: 'users',
        where: { email: { equals: email } },
      })
      if (docs[0]) {
        const { schoolName, aresSchoolCode, setupBy, setupAt, features } = original
        await payload.updateGlobal({
          slug: 'system-settings',
          data: {
            features,
            schoolName: schoolName ?? null,
            schoolAddress: null,
            aresSchoolCode: aresSchoolCode ?? null,
            setupBy: setupBy ?? null,
            setupAt: setupAt ?? null,
          },
        })
        await deleteUserFixture(payload, docs[0].id)
      }
      await purgeMarked(payload, MARK)
      await clearLoginTargetBudget(payload, email)
    }
  })
}
