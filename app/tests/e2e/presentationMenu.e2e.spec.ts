/**
 * Issue 652: presentations get a visible home on the lesson plan page and a count in the catalogue.
 *
 * A three-lesson plan has Official presentations for lessons 1 and 3, and a presentation without an
 * Official version for lesson 2 (which must not count or show). It also keeps an Official
 * presentation for a lesson 4 the plan does not have (as after a re-import that dropped a lesson):
 * the lesson page has no row for it, so the catalogue does not count it either (issue 1069). The
 * role fixture's own one-lesson plan has none. Lessons 1 and 3 have
 * titles with long unbroken words, and lesson 1's slides were made for an older title with one, for
 * the phone-width check. The plan goes through `ingestItems`, as an upload does, so its lessons are
 * numbered.
 */
import { expect, test, type Page } from '@playwright/test'

import { storeDeckSpec } from '../../src/decks/storage'
import { ingestItems } from '../../src/ingest/index'
import type { DeckVersion } from '../../src/payload-types'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, minimalResourceLinks, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { expectPresentationDownloadRequest } from '../helpers/presentationDownload'

const spec = pilotDeckSpec()
const SUBSTRAND_ID = '98.6'
/** The plan's visible name, as a real one reads. Its stored title (`titleDoc`) carries `MARK`, which is
 *  what the fixture's teardown matches; a `MARK` in the visible name would be a run longer than a
 *  phone is wide, and the width checks below would measure the fixture rather than the page. */
const SUBSTRAND_NAME = 'Cells and their presentations'
/** Long unbroken words, from one that just fits a phone row on its own to longer ones. */
const LONG_TITLES: Record<number, string> = {
  1: 'Hydrochlorofluorocarbons',
  3: `Pneumonoultramicroscopicsilicovolcanoconiosis${'x'.repeat(20)}`,
}
const OLD_TITLE = `Older${'y'.repeat(50)}`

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
      title: LONG_TITLES[index + 1] ?? `${MARK}Lesson title ${index + 1}`,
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

async function createDeck(lessonNumber: number, official: boolean, substrandId = SUBSTRAND_ID) {
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK}Lesson ${lessonNumber} deck`,
      lessonPlan: planId,
      subjectGrade: fx.subjectGrade.id,
      substrandId,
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
  await createDeck(4, true, ` ${SUBSTRAND_ID} `)
  // As if lesson 1's slides were made before the lesson was retitled (issue 535). The field is
  // written only by a hook on create, so it is set on the row directly.
  await fx.payload.db.updateOne({
    collection: 'deck-versions',
    id: decks.get(1)!.versionId,
    data: { planLessonTitle: OLD_TITLE },
  })
})

test.afterAll(async () => {
  await fx?.teardown()
})

const lessonRow = (page: Page, n: number) => page.locator(`details[data-lesson="${n}"]`)
/** A lesson with a presentation: its `<details>` and, beside it, the menu. */
const presentationRow = (page: Page, n: number) =>
  page.locator(`.doc-disclosure-row:has(> details[data-lesson="${n}"])`)
const menuButton = (page: Page, n: number) =>
  page.getByRole('button', { name: `Lesson ${n} presentation` })

test('the catalogue counts Official presentations, and says nothing for a plan with none', async ({
  page,
}) => {
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/`)
  for (const [name, count] of [
    [SUBSTRAND_NAME, '3 lessons · 2 presentations'],
    [`${MARK}Sub-strand`, '1 lesson'],
  ]) {
    const row = page.locator('.substrand-row', { hasText: name })
    await page
      .locator('.strand-section')
      .filter({ has: row })
      .locator('summary.strand-head')
      .click()
    await expect(row.locator('.substrand-count')).toHaveText(count)
  }
})

test('a Teacher downloads and asks for editing access from the simpler lesson page at 1280px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/lessons/${planId}`)

  await expect(page.locator('.lesson-context')).toHaveCount(0)
  await expect(page.getByText(/^Updated from ARES on/)).toHaveCount(0)
  const details = page.locator('.lesson-details')
  await details.locator('summary').click()
  await expect(details.locator('dt')).toHaveText(['Last updated', 'Lessons', 'Presentations'])
  await expect(details.locator('dd').nth(1)).toHaveText('3')
  await expect(details.locator('dd').nth(2)).toHaveText('2')
  await expect(details.locator('time')).toBeVisible()
  await details.locator('summary').click()

  const bar = page.locator('.export-bar')
  await expect(bar.locator('> *')).toHaveText(
    ['Lesson plan', /PDF\s*Word/, 'All presentations ▾', 'More ▾'],
    { useInnerText: true },
  )
  const more = bar.getByRole('button', { name: 'More ▾' })
  await more.click()
  const menu = bar.locator('.share-menu')
  await expect(menu.locator('.share-menu__heading')).toHaveText(SUBSTRAND_NAME)
  await expect(menu.getByText('All presentations', { exact: true })).toHaveCount(0)
  const documents = menu.getByRole('group', { name: 'Other documents' })
  await expect(documents.locator('.share-menu__row').last()).toContainText('Everything, in one ZIP')
  await expect(documents.locator('.share-menu__row').last().getByRole('button')).toHaveText([
    'PDF',
    'Word',
  ])
  await expect(menu.getByRole('group', { name: 'Send to a colleague' })).toBeVisible()
  await page.keyboard.press('Escape')
  await bar.getByRole('button', { name: 'All presentations ▾' }).click()
  await expect(menu.getByRole('button')).toHaveText(['PDF'])
  await page.keyboard.press('Escape')

  await expect(page.locator('.presentation-menu')).toHaveCount(0)
  const row = lessonRow(page, 1)
  const marker = row.locator('summary .lesson-presentation-marker')
  await expect(marker).toHaveText('Presentation')
  await expect(lessonRow(page, 2).locator('.lesson-presentation-marker')).toHaveCount(0)
  const box = row.locator('.lesson-presentation')
  await expect(box).toBeHidden()
  await marker.click()
  await expect(row.locator('summary + .lesson-presentation')).toBeVisible()
  await expect(box.locator('strong')).toHaveText('Lesson 1 presentation')
  await expect(box.locator('.lesson-presentation__downloads').getByRole('button')).toHaveText([
    'PDF',
    'PowerPoint',
    'Teacher aids',
  ])
  await expect(box.getByRole('button', { name: 'Add to favourites' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  const { id, versionId } = decks.get(1)!
  await expectPresentationDownloadRequest(
    page,
    box.getByRole('button', { name: 'Download this presentation as PDF' }),
    `/api/decks/${id}/download?planVersion=${planVersionId}&deckVersion=${versionId}&as=pdf`,
  )

  const request = page.getByRole('button', { name: 'Ask for editing access' })
  const footer = page.locator('.doc-disclosures + .lesson-editing-request')
  await expect(bar.getByRole('button', { name: /editing access/i })).toHaveCount(0)
  await expect(footer.getByRole('button', { name: 'Ask for editing access' })).toBeVisible()
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.url().endsWith(`/lesson-plans/${planId}/request-editing`)),
    request.click(),
  ])
  expect(response.ok()).toBe(true)
  await expect(footer.getByRole('status')).toHaveText('Editing access requested')
  await expect(request).toHaveCount(0)
  await page.reload()
  await expect(footer.getByRole('status')).toHaveText('Editing access requested')
  await expect(request).toHaveCount(0)
})

test('at 360px a Teacher sees centred, 32px presentation markers without the word', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/lessons/${planId}`)
  const bar = page.locator('.export-bar')
  await expect(bar.getByRole('button', { name: 'Presentations ▾', exact: true })).toBeVisible()
  await expect(bar.getByRole('button', { name: 'Word', exact: true })).toHaveCount(0)
  await expect(page.locator('.lesson-presentation-marker')).toHaveCount(2)
  // The long titles can wrap, including the second row with a marker.
  for (const n of [1, 3]) {
    const summary = lessonRow(page, n).locator('summary')
    const marker = summary.locator('.lesson-presentation-marker')
    await expect(marker.locator('span')).toBeHidden()
    const icon = await marker.locator('svg').boundingBox()
    const row = await summary.boundingBox()
    expect(icon?.width).toBe(32)
    expect(icon?.height).toBe(32)
    expect(Math.abs(icon!.y + icon!.height / 2 - (row!.y + row!.height / 2))).toBeLessThanOrEqual(2)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
})

test('a Teacher with editing access keeps the Presentation and Share menus and their keyboard behaviour', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}/lessons/${planId}`)
  await expect(page.locator('.lesson-context')).toHaveText(/^Lesson version .* · Official$/)
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Share ▾', exact: true })).toBeVisible()

  // Lessons 1 and 3 have the button; lesson 2 (no Official version) and the other rows do not.
  await expect(page.getByRole('button', { name: /^Lesson \d+ presentation$/ })).toHaveCount(2)
  // The menu is beside each summary, not inside it; the summary holds only its hidden copy.
  for (const n of [1, 3]) {
    await expect(presentationRow(page, n).locator('> .presentation-menu')).toHaveCount(1)
    await expect(lessonRow(page, n).locator('summary button, summary a')).toHaveCount(0)
  }
  await expect(page.locator('.doc-disclosures > details[data-lesson="2"]')).toHaveCount(1)
  await expect(page.locator('.presentation-menu')).toHaveCount(2)
  await expect(page.locator('.doc-disclosure-row')).toHaveCount(2)

  const row = lessonRow(page, 3)
  const isOpen = () => row.evaluate((el) => (el as HTMLDetailsElement).open)
  expect(await isOpen()).toBe(false)
  // The button sits on the summary's row, at its right end.
  const [buttonBox, summaryBox] = await Promise.all([
    menuButton(page, 3).boundingBox(),
    row.locator('summary').boundingBox(),
  ])
  expect(buttonBox!.y).toBeGreaterThanOrEqual(summaryBox!.y)
  expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(summaryBox!.y + summaryBox!.height)
  expect(summaryBox!.x + summaryBox!.width - (buttonBox!.x + buttonBox!.width)).toBeLessThan(24)
  await menuButton(page, 3).click()
  await expect(menuButton(page, 3)).toHaveAttribute('aria-expanded', 'true')
  const menu = presentationRow(page, 3).locator('.share-menu')
  await expect(menu).toBeVisible()
  // The section did not open.
  expect(await isOpen()).toBe(false)

  const { id, versionId } = decks.get(3)!
  const download = `/api/decks/${id}/download?planVersion=${planVersionId}&deckVersion=${versionId}`
  // The DOWNLOAD group shows the short names; each button's accessible name keeps the full meaning.
  await expect(
    menu.getByRole('group', { name: 'Download' }).locator('.share-menu__row').getByRole('button'),
  ).toHaveText(['PDF', 'PPTX', '.zip'])
  await expect(menu.getByRole('button', { name: 'Add to favourites' })).toBeVisible()
  // Below the downloads, the Share menu's items for this presentation (issue 654).
  await expect(menu.getByRole('link', { name: 'Message a colleague' })).toHaveAttribute(
    'href',
    `/messages?deckVersion=${versionId}`,
  )
  await expectPresentationDownloadRequest(
    page,
    menu.getByRole('button', { name: 'Download this presentation as PDF' }),
    `${download}&as=pdf`,
  )
  await expectPresentationDownloadRequest(
    page,
    menu.getByRole('button', { name: 'Download this presentation as PPTX' }),
    `${download}&as=pptx`,
  )
  // The heading: the sub-strand name, then the lesson and the version. No footer says what acts on what.
  await expect(menu.locator('.share-menu__heading-title')).toHaveText(SUBSTRAND_NAME)
  await expect(menu.locator('.share-menu__heading-meta span')).toHaveText(['Lesson 3', 'v1.0.2'])
  await expect(menu).not.toContainText('Everything here acts')
  await expect(menu.locator('.share-menu__group-label')).toHaveText(['DOWNLOAD', 'DISCUSS'])

  // Closing it leaves the section shut too.
  await menuButton(page, 3).click()
  await expect(menu).toHaveCount(0)
  expect(await isOpen()).toBe(false)

  // From the keyboard: Escape from an item inside puts focus back on the button.
  await menuButton(page, 3).focus()
  await page.keyboard.press('Enter')
  await expect(menu).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(menu.getByRole('link', { name: 'Edit presentation' })).toBeFocused()
  // Version history (issue 1424) sits between Edit presentation and the downloads.
  await page.keyboard.press('Tab')
  await expect(menu.getByRole('button', { name: 'Version history' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(
    menu.getByRole('button', { name: 'Download this presentation as PDF' }),
  ).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(menuButton(page, 3)).toBeFocused()
  expect(await isOpen()).toBe(false)

  // Focus leaving the menu closes it, so an open panel never covers the next row's button: Tab past
  // the menu's last item (to the lesson's summary), or Shift+Tab back before the button.
  const summary = row.locator('summary')
  for (const [n, key] of [
    [1, 'Tab'],
    [3, 'Tab'],
    [1, 'Shift+Tab'],
    [3, 'Shift+Tab'],
  ] as const) {
    await menuButton(page, n).focus()
    await page.keyboard.press('Enter')
    const panel = presentationRow(page, n).locator('.share-menu')
    await expect(panel).toBeVisible()
    // Tab through every item in the menu and one more; Shift+Tab once.
    const presses = key === 'Tab' ? (await panel.locator('a, button').count()) + 1 : 1
    for (let i = 0; i < presses; i++) await page.keyboard.press(key)
    await expect(panel).toHaveCount(0)
    if (key === 'Tab') await expect(lessonRow(page, n).locator('summary')).toBeFocused()
  }

  // The button is next to its summary in tab order even with the lesson open, not after the lesson.
  await summary.click()
  expect(await isOpen()).toBe(true)
  await summary.focus()
  await page.keyboard.press('Shift+Tab')
  await expect(menuButton(page, 3)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(summary).toBeFocused()
  await summary.click()
  expect(await isOpen()).toBe(false)

  // The Share menu no longer lists each lesson's presentation. It acts on the whole plan: the only
  // presentation rows are the two that download them all (issue 653).
  await page.getByRole('button', { name: /^Share/ }).click()
  const share = page.locator('.export-bar .share-menu')
  await expect(share).toBeVisible()
  // The same heading as the Presentation menu, for the lesson plan, and no footer.
  await expect(share.locator('.share-menu__heading-title')).toHaveText(SUBSTRAND_NAME)
  await expect(share.locator('.share-menu__heading-meta span').first()).toHaveText('Lesson plan')
  await expect(share.locator('.share-menu__heading-meta span').last()).toHaveText(
    /^v\d+\.\d+\.\d+$/,
  )
  await expect(share).not.toContainText('Everything here acts')
  await expect(share).not.toContainText(/lesson \d+ presentation|presentation · lesson/i)
  await expect(share.locator('a[href*="/api/decks/"]')).toHaveCount(0)
  const downloadAll = share.getByRole('group', { name: 'Download' })
  await expect(
    downloadAll.getByRole('button', { name: 'Download all presentations as PDF' }),
  ).toHaveText('PDF')
})

test('a teacher with editing access opens the editor from Edit presentation', async ({ page }) => {
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}/lessons/${planId}`)
  await menuButton(page, 1).click()
  const menu = presentationRow(page, 1).locator('.share-menu')
  await expect(menu.getByRole('link').first()).toHaveText('Edit presentation')
  await expect(
    menu.getByRole('group', { name: 'Download' }).locator('.share-menu__row').getByRole('button'),
  ).toHaveText(['PDF', 'PPTX', '.zip'])
  await expect(menu.getByRole('button', { name: 'Add to favourites' })).toBeVisible()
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
  // Long words in the titles break, so each button stays inside the row.
  for (const n of [1, 3]) {
    await expect(lessonRow(page, n).locator('summary')).toContainText(LONG_TITLES[n])
    const { left, right } = await menuButton(page, n).evaluate((el) => {
      const { left, right } = el.getBoundingClientRect()
      return { left, right }
    })
    expect(left).toBeGreaterThanOrEqual(0)
    expect(right).toBeLessThanOrEqual(width)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)

  const button = menuButton(page, 1)
  await expect(button.locator('svg')).toBeVisible()
  await expect(button.locator('.presentation-menu__word')).toBeHidden()
  await button.click()
  const menu = presentationRow(page, 1).locator('.share-menu')
  const note = menu.getByText('This presentation was made for')
  await expect(note).toContainText(OLD_TITLE)
  for (const element of [button, note, ...(await menu.locator('a, button').all())]) {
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
