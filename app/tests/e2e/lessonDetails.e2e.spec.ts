import { test, expect } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import {
  minimalBundleContent,
  setupRoleFixture,
  setAdvancedTools,
  type RoleFixture,
} from '../helpers/fixtures'

let fx: RoleFixture
let versionId: number
test.beforeAll(async () => {
  fx = await setupRoleFixture()
  await setAdvancedTools(fx.payload, false)
  const version = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    overrideAccess: true,
    data: {
      ...minimalBundleContent(),
      title: fx.version.title,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.1',
      author: fx.users.editor.id,
      sourceVersion: fx.version.id,
    } as never,
  })
  versionId = version.id
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: versionId },
  })
})
test.afterAll(async () => {
  await fx?.teardown()
})

test('the lesson page offers both companion documents in Word and PDF', async ({ page }) => {
  await loginAs(page, fx, 'teacher')
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${versionId}`)
  await page.getByRole('button', { name: 'More ▾' }).click()
  const download = page.getByRole('group', { name: 'Other documents', exact: true })
  for (const label of ['Compact Teacher Guide', 'Student Summary Table']) {
    await expect(
      download.getByRole('button', { name: `Open ${label} as PDF`, exact: true }),
    ).toBeVisible()
    await expect(
      download.getByRole('button', { name: `Download ${label} as Word`, exact: true }),
    ).toBeVisible()
  }
})

for (const role of ['teacher', 'editor'] as const) {
  test(`${role === 'teacher' ? 'Teacher' : 'Teacher with editing access'} can open Details in Standard mode`, async ({
    page,
  }) => {
    await loginAs(page, fx, role)
    await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${versionId}`)
    const disclosure = page.locator('.lesson-details')
    const toggle = disclosure.locator('summary')
    const fields = disclosure.locator('dl')
    await expect(disclosure).not.toHaveAttribute('open')
    await expect(fields).toBeHidden()

    // Keyboard and pointer activation, including a phone viewport. Inspection stays on this page.
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 800 })
      await toggle.focus()
      await toggle.press('Enter')
      // "Details" for everyone; "Versions & details" only with editing access and more than one
      // version (the fixture has two), which is the existing version-controls gate.
      await expect(toggle).toHaveAccessibleName(
        role === 'teacher' ? 'Details' : 'Versions & details',
      )
      await expect(disclosure).toHaveAttribute('open', '')
      if (role === 'teacher') {
        await expect(fields.locator('dt')).toHaveText(['Last updated', 'Lessons'])
        await expect(fields.locator('time')).toHaveCount(1)
      } else {
        await expect(fields).toContainText(fx.users.editor.name)
        const basedOn = fields.locator('dt:text-is("Based on version") + dd')
        await expect(basedOn).toHaveText(fx.version.semver!)
        await expect(fields.locator('time')).toHaveCount(2)
      }
      await expect(fields).not.toContainText(fx.users.editor.email)
      await expect(page).toHaveURL(`${BASE}/lessons/${fx.plan.id}?version=${versionId}`)
      expect(await fields.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(
        width,
      )
      await toggle.click()
      await expect(fields).toBeHidden()
    }

    // A second visit starts closed. For someone with editing access, the base is still readable.
    const nextId = role === 'teacher' ? versionId : fx.version.id
    await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${nextId}`)
    await expect(disclosure).not.toHaveAttribute('open')
    await toggle.click()
    if (role === 'teacher') {
      await expect(fields.locator('dt')).toHaveText(['Last updated', 'Lessons'])
    } else {
      await expect(fields).toContainText('ARES upload')
      await expect(fields).toContainText('First version')
      await expect(fields).not.toContainText(fx.users.editor.name)
    }
  })
}
