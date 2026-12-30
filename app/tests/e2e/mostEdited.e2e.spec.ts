/**
 * Most edited in the browser (issues 1295 and 1296): a teacher with editing access saves a changed slide,
 * or a changed lesson plan, with a reason, and the Most edited tab counts it.
 */
import { expect, test } from '@playwright/test'

import { storeDeckSpec } from '../../src/decks/storage'
import type { DeckVersion } from '../../src/payload-types'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { expandLessons, openEditor } from '../helpers/editRecoveryUi'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { saveBox, saveBoxButton } from '../helpers/saveBox'

let fx: RoleFixture
let sourceId: number

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK}Lesson deck`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: fx.version.meta!.substrand_id!,
      lessonNumber: 1,
      importFingerprint: `${MARK}most-edited-e2e`,
    },
  })
  const source = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
    },
  })
  sourceId = source.id
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: source.id },
  })
})

test.afterAll(async () => {
  await fx?.teardown()
})

test('a slide saved with the reason Mistake is counted on Most edited, and its row opens the version', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}/admin/collections/deck-versions/${sourceId}?edit=1`)
  const list = page.getByRole('navigation', { name: 'Slide list' })
  // The first entry is the presentation's own details, so slide 3 is the fourth.
  await list.getByRole('button').nth(3).click()
  const note = page.locator('#field-spec__slides__2__notes__say__0__value')
  await note.fill('Give each pair one minute to agree.')

  const bar = page.getByRole('button', { name: 'Save as new version' })
  await bar.click()
  const box = saveBox(page)
  await expect(box).toContainText('You changed slide 3. This should make version 1.0.1.')
  await expect(box).toContainText('Why did you change it? (optional)')
  await expect(box).toContainText("Please don't write learners' names or ID numbers.")

  // Cancel saves nothing and keeps the change.
  await box.getByRole('button', { name: 'Cancel' }).click()
  await expect(box).toHaveCount(0)
  await expect(note).toHaveValue('Give each pair one minute to agree.')
  await expect(page).toHaveURL(new RegExp(`/deck-versions/${sourceId}\\?`))

  await bar.click()
  await box.getByRole('button', { name: 'Mistake', exact: true }).click()
  await box.getByLabel('Note (optional)').fill('The time was wrong.')
  await box.getByRole('button', { name: 'Save as new version' }).click()
  await expect(page).not.toHaveURL(new RegExp(`/deck-versions/${sourceId}\\?`), {
    timeout: 60_000,
  })
  await expect(page.locator('.lesson-controls__semver')).toHaveText('v1.0.1')
  // The reason stays with the version, in the presentation's own version history.
  await page.getByRole('button', { name: 'More ▾' }).click()
  await page.getByRole('button', { name: 'Version history' }).click()
  const history = page.getByRole('dialog', { name: 'Version history' })
  await expect(history).toContainText('Version 1.0.1 (viewing)')
  await expect(history).toContainText('Why: Mistake')
  await expect(history).toContainText('Note: The time was wrong.')
  await expect(history.getByRole('link', { name: 'Version 1.0.0' })).toBeVisible()
  await history.getByRole('button', { name: 'Close' }).click()

  await page.goto(`${BASE}/discuss`)
  await page.getByRole('link', { name: 'Most edited' }).click()
  await page.waitForURL(/\/discuss\/most-edited$/)
  await page.getByLabel('Subject').selectOption({ label: `${MARK}Biology` })
  await page.getByLabel('Reason').selectOption('mistake')
  await page.getByRole('button', { name: 'Show', exact: true }).click()
  await page.waitForURL(/tag=mistake/)
  const row = page.getByRole('row', { name: /Lesson 1 · Slide 3 · v1\.0\.0/ })
  await expect(row.getByRole('cell')).toHaveText([/Slide 3/, '1', '1', '1', '0', '0', '0', /\d{4}/])
  await expect(page.getByRole('button', { name: 'Download as CSV' })).toHaveCount(0)

  await row.getByRole('link').click()
  await page.waitForURL(/\/discuss\/most-edited\/versions\?/)
  const version = page.getByRole('row', { name: /v1\.0\.1/ })
  await expect(version).toContainText(fx.users.editor.name!)
  await expect(version).toContainText('Mistake')
  await expect(version).toContainText('The time was wrong.')
})

test('a lesson phase saved with the reason Unclear is counted under Lesson plans', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const content = minimalBundleContent()
  content.lessons[0]!.framework[0]!.phase = 'Explain Phase'
  const source = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      title: `${MARK}Most edited plan`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.1.0',
    } as never,
  })
  await loginAs(page, fx, 'editor')
  await openEditor(page, source.id)
  await expandLessons(page)
  for (const button of await page.getByRole('button', { name: 'Show All', exact: true }).all()) {
    if (await button.isVisible()) await button.click()
  }
  await page
    .locator('#field-lessons__0__framework__0__teacherMoves')
    .fill('Ask each pair to say why.')

  await page.getByRole('button', { name: 'Save as new version' }).click()
  const box = saveBox(page)
  await expect(box).toContainText(
    'You changed Lesson 1 · Explain Phase. This should make version 1.1.1.',
  )
  await box.getByRole('button', { name: 'Unclear', exact: true }).click()
  await box.getByLabel('Note (optional)').fill('Teachers did not know what to ask.')
  await saveBoxButton(page).click()
  await expect(page.locator('.lesson-controls__semver')).toHaveText('v1.1.1', { timeout: 60_000 })

  await page.goto(`${BASE}/discuss/most-edited`)
  await page.getByLabel('Subject').selectOption({ label: `${MARK}Biology` })
  await page.getByLabel('Reason').selectOption('unclear')
  await page.getByRole('button', { name: 'Show', exact: true }).click()
  await page.waitForURL(/tag=unclear/)
  const plans = page.getByRole('region', { name: 'Lesson plans' })
  const row = plans.getByRole('row', { name: /Lesson 1 · Explain Phase · v1\.1\.0/ })
  await expect(row.getByRole('cell')).toHaveText([
    /Explain Phase/,
    '1',
    '1',
    '0',
    '1',
    '0',
    '0',
    /\d{4}/,
  ])
  await expect(plans).toContainText('Showing 1 of 1 section.')

  await row.getByRole('link').click()
  await page.waitForURL(/\/discuss\/most-edited\/versions\?/)
  await expect(page.getByRole('row', { name: /v1\.1\.1/ })).toContainText(
    'Teachers did not know what to ask.',
  )
})
