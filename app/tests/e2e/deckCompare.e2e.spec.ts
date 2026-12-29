/**
 * Comparing two versions of a presentation (issue 1302): a teacher with editing access changes a
 * slide's notes, saves, and opens Compare from the editor and from the lesson page.
 */
import { expect, test } from '@playwright/test'

import { storeDeckSpec } from '../../src/decks/storage'
import type { DeckVersion } from '../../src/payload-types'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { saveVersion } from '../helpers/saveBox'

const spec = pilotDeckSpec()
const NEW_NOTE = 'Give every pair a hand lens before they start.'

let fx: RoleFixture
let deckId: number
let officialId: number

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK} Compare deck`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: fx.version.meta!.substrand_id!,
      lessonNumber: 1,
      importFingerprint: 'deck-compare-test',
    },
  })
  deckId = deck.id
  const official = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deckId,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
    },
  })
  officialId = official.id
  await fx.payload.update({
    collection: 'decks',
    id: deckId,
    data: { officialVersion: officialId },
  })
})

test.afterAll(async () => {
  await fx?.teardown()
})

test('a changed teacher note shows red and green in its slide’s row', async ({ page }) => {
  test.setTimeout(90_000)
  await loginAs(page, fx, 'editor')

  // One version: nothing to compare yet.
  const menu = page.getByRole('button', { name: 'Lesson 1 presentation' })
  const menuCompare = page.locator('.share-menu').getByRole('link', { name: 'Compare' })
  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  await menu.click()
  await expect(page.getByRole('link', { name: 'Edit presentation' })).toBeVisible()
  await expect(menuCompare).toHaveCount(0)

  await page.goto(`${BASE}/admin/collections/deck-versions/${officialId}?edit=1`)
  const compareToOfficial = page.getByRole('link', {
    name: 'Compare to Official, opens in a new tab',
  })
  await page
    .getByRole('navigation', { name: 'Slide list' })
    .getByRole('button', { name: /^3 · / })
    .click()
  await page.locator('#field-spec__slides__2__notes__say__0__value').fill(NEW_NOTE)
  await expect(compareToOfficial).toHaveCount(0)
  await saveVersion(page)
  await expect(page.locator('.lesson-controls__semver')).toHaveText('v1.0.1')
  const savedId = Number(new URL(page.url()).pathname.split('/').pop())

  const opened = page.waitForEvent('popup')
  await compareToOfficial.click()
  const compare = await opened
  await expect(compare).toHaveURL(
    `${BASE}/decks/${deckId}/compare?from=${officialId}&to=${savedId}`,
  )
  await expect(compare.getByRole('heading', { level: 1 })).toContainText('Compare: Lesson 1 · ')
  await expect(compare.locator('.compare-summary')).toHaveText('1 changed area')

  const name = `Slide 3 · ${spec.slides[2]!.title}`
  const changed = compare.getByRole('navigation', { name: 'Changed areas' }).getByRole('link')
  await expect(changed).toHaveText([name])
  const row = compare.locator('#cmp-presentation-slide-3')
  await expect(row.getByRole('heading', { name, exact: true })).toBeVisible()
  const [before, after] = [row.locator('.compare-pane').nth(0), row.locator('.compare-pane').nth(1)]
  await expect(before.locator('del[data-match-type="delete"]').first()).toBeVisible()
  await expect(before).not.toContainText('hand lens')
  await expect(after).toContainText(NEW_NOTE)
  await expect(after.locator('ins[data-match-type="create"]').first()).toBeVisible()

  // "Changes only" hides other slides and the unchanged fields in this slide.
  for (const pane of [before, after]) {
    await expect(pane.getByRole('heading', { level: 6 })).toHaveText(['Say'])
  }
  const unchanged = compare.locator('#cmp-presentation-slide-1')
  await expect(unchanged).toBeHidden()
  await compare.getByRole('button', { name: 'Changes only' }).click()
  await expect(unchanged).toBeVisible()
  await expect(compare.locator('.compare-group')).toHaveCount(spec.slides.length + 1)
  for (const pane of [before, after]) {
    await expect(pane.getByRole('heading', { name: 'Title', exact: true })).toBeVisible()
    await expect(pane.getByRole('heading', { name: 'Look for', exact: true })).toBeVisible()
  }

  // Another choice in the pickers stays on this presentation's page.
  await compare
    .getByRole('combobox', { name: 'Compare from version' })
    .selectOption(String(savedId))
  await expect(compare).toHaveURL(`${BASE}/decks/${deckId}/compare?from=${savedId}&to=${savedId}`)
  await expect(compare.locator('.compare-summary')).toHaveText('These are the same version.')
  await expect(compare.getByRole('combobox', { name: 'Compare from version' })).toHaveValue(
    String(savedId),
  )
  await expect(compare.getByRole('combobox', { name: 'Compare to version' })).toHaveValue(
    String(savedId),
  )
  await expect(compare.getByRole('button', { name: 'Changes only' })).toHaveCount(0)
  await expect(compare.getByRole('navigation', { name: 'Changed areas' })).toHaveCount(0)
  await expect(compare.locator('.compare-grid')).toHaveCount(0)

  // The lesson page now offers it too.
  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  await menu.click()
  await menuCompare.click()
  await expect(page).toHaveURL(`${BASE}/decks/${deckId}/compare`)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Compare: ')
})
