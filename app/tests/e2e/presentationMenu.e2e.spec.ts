/**
 * Issue 652: presentations get a visible home on the lesson plan page and a count in the catalogue.
 *
 * A three-lesson plan has Official presentations for lessons 1 and 3, and a presentation without an
 * Official version for lesson 2 (which must not count or show). The role fixture's own one-lesson
 * plan has none. The plan goes through `ingestItems`, as an upload does, so its lessons are numbered.
 */
import { expect, test, type Page } from '@playwright/test'

import { storeDeckSpec } from '../../src/decks/storage'
import { ingestItems } from '../../src/ingest/index'
import type { DeckVersion } from '../../src/payload-types'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, minimalResourceLinks, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const spec = pilotDeckSpec()
const SUBSTRAND_ID = '98.6'
const SUBSTRAND_NAME = `${MARK}Presentations plan`

let fx: RoleFixture
let planId: number
let planVersionId: number
/** lesson number → the deck id and its Official version id, for the lessons that have one. */
const decks = new Map<number, { id: number; versionId: number }>()

/** A contract-valid raw ARES bundle for the fixture's subject-grade (the reingest suite's shape). */
function rawBundle(lessonCount: number): Record<string, unknown> {
  return {
    schemaVersion: '1.0.0',
    META: {
      subject: `${MARK}Biology`,
      grade: 12,
      substrand_id: SUBSTRAND_ID,
      substrand_name: SUBSTRAND_NAME,
      titleDoc: `${MARK}Presentations plan`,
    },
    UNIT: null,
    LESSONS: Array.from({ length: lessonCount }, (_, index) => ({
      number: index + 1,
      title: `${MARK}Lesson title ${index + 1}`,
      duration: '40 minutes',
      slo: { purpose: 'p', knowledge: 'k', skills: 's', attitudes: 'a', keyInquiry: 'q' },
      framework: [
        {
          phase: 'Predict Phase',
          learnerExperience: 'x',
          teacherMoves: 'y',
          sensemakingStrategy: 'z',
          formativeAssessment: 'w',
        },
      ],
      summaryTablePrompt: { observed: 'o', learned: 'l', explained: 'e' },
      resourceLinks: minimalResourceLinks(),
    })),
    FINAL_EXPLANATION: null,
    SUMMARY_TABLE: null,
  }
}

async function createDeck(lessonNumber: number, official: boolean) {
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK}Lesson ${lessonNumber} deck`,
      lessonPlan: planId,
      subjectGrade: fx.subjectGrade.id,
      substrandId: SUBSTRAND_ID,
      lessonNumber,
      importFingerprint: `presentation-menu-${lessonNumber}`,
    },
  })
  const version = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.2',
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
    },
  })
  if (!official) return
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: version.id },
  })
  decks.set(lessonNumber, { id: deck.id, versionId: version.id })
}

test.beforeAll(async () => {
  test.setTimeout(120_000)
  fx = await setupRoleFixture()
  const [imported] = await ingestItems(fx.payload, [
    { name: 'presentations.json', extract: () => rawBundle(3) },
  ])
  planId = imported.id
  const plan = await fx.payload.findByID({ collection: 'lesson-plans', id: planId, depth: 0 })
  planVersionId = plan.officialVersion as number
  await createDeck(1, true)
  await createDeck(2, false)
  await createDeck(3, true)
})

test.afterAll(async () => {
  await fx?.teardown()
})

const lessonRow = (page: Page, n: number) => page.locator(`details[data-lesson="${n}"]`)
const menuButton = (page: Page, n: number) =>
  page.getByRole('button', { name: `Lesson ${n} presentation` })

test('the catalogue counts Official presentations, and says nothing for a plan with none', async ({
  page,
}) => {
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/`)
  await expect(
    page.locator('.substrand-row', { hasText: SUBSTRAND_NAME }).locator('.substrand-count'),
  ).toHaveText('3 lessons · 2 presentations')
  await expect(
    page.locator('.substrand-row', { hasText: `${MARK}Sub-strand` }).locator('.substrand-count'),
  ).toHaveText('1 lesson')
})

test('a teacher without editing access gets the downloads from the lesson row, not Edit', async ({
  page,
}) => {
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/lessons/${planId}`)

  // Lessons 1 and 3 have the button; lesson 2 (no Official version) and the other rows do not.
  await expect(page.getByRole('button', { name: /^Lesson \d+ presentation$/ })).toHaveCount(2)
  for (const [n, count] of [
    [1, 1],
    [2, 0],
    [3, 1],
  ]) {
    await expect(lessonRow(page, n).locator('.presentation-menu')).toHaveCount(count)
  }
  await expect(page.locator('.presentation-menu')).toHaveCount(2)

  const row = lessonRow(page, 3)
  const isOpen = () => row.evaluate((el) => (el as HTMLDetailsElement).open)
  expect(await isOpen()).toBe(false)
  await menuButton(page, 3).click()
  await expect(menuButton(page, 3)).toHaveAttribute('aria-expanded', 'true')
  const menu = row.locator('.share-menu')
  await expect(menu).toBeVisible()
  // The section did not open.
  expect(await isOpen()).toBe(false)

  const { id, versionId } = decks.get(3)!
  const download = `/api/decks/${id}/download?planVersion=${planVersionId}&deckVersion=${versionId}`
  await expect(menu.getByRole('link')).toHaveText(['Download — PDF', 'Download — PowerPoint'])
  await expect(menu.getByRole('link', { name: 'Download — PDF' })).toHaveAttribute(
    'href',
    `${download}&as=pdf`,
  )
  await expect(menu.getByRole('link', { name: 'Download — PowerPoint' })).toHaveAttribute(
    'href',
    `${download}&as=pptx`,
  )
  await expect(menu).toContainText('Everything here acts on the Lesson 3 presentation (1.0.2).')

  // Closing it leaves the section shut too.
  await menuButton(page, 3).click()
  await expect(menu).toHaveCount(0)
  expect(await isOpen()).toBe(false)

  // The Share menu no longer lists presentations.
  await page.getByRole('button', { name: /^Share/ }).click()
  const share = page.locator('.export-bar .share-menu')
  await expect(share).toBeVisible()
  await expect(share).not.toContainText(/presentation/i)
})

test('a teacher with editing access opens the editor from Edit presentation', async ({ page }) => {
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}/lessons/${planId}`)
  await menuButton(page, 1).click()
  const menu = lessonRow(page, 1).locator('.share-menu')
  await expect(menu.getByRole('link')).toHaveText([
    'Edit presentation',
    'Download — PDF',
    'Download — PowerPoint',
  ])
  expect(await lessonRow(page, 1).evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false)
  await menu.getByRole('link', { name: 'Edit presentation' }).click()
  await expect(page).toHaveURL(
    new RegExp(`/admin/collections/deck-versions/${decks.get(1)!.versionId}\\?`),
  )
})

test('at phone width the button is a slides icon and nothing overflows sideways', async ({
  page,
}) => {
  const width = 320
  await loginAs(page, fx, 'editor')
  await page.setViewportSize({ width, height: 800 })
  await page.goto(`${BASE}/lessons/${planId}`)
  const button = menuButton(page, 1)
  await expect(button.locator('svg')).toBeVisible()
  await expect(button.locator('.presentation-menu__word')).toBeHidden()
  await button.click()
  const menu = lessonRow(page, 1).locator('.share-menu')
  for (const element of [button, ...(await menu.getByRole('link').all())]) {
    await expect(element).toBeVisible()
    const { left, right } = await element.evaluate((el) => {
      const { left, right } = el.getBoundingClientRect()
      return { left, right }
    })
    expect(left).toBeGreaterThanOrEqual(0)
    expect(right).toBeLessThanOrEqual(width)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
})
