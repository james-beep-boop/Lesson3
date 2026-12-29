import { expect, test, type Page } from '@playwright/test'
import { aresUploadRequest, fixtureDeck, importDeckFixture } from '../helpers/aresUpload'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'

import { storeDeckSpec } from '../../src/decks/storage'
import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { rawToBundle } from '../../src/ingest/toBundle'
import { relId } from '../../src/lib/relId'
import type { DeckVersion } from '../../src/payload-types'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { checkEditingBar, indicator, restorePrompt } from '../helpers/editRecoveryUi'
import { createVersionFixture, MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { panelRegion } from '../helpers/manageUi'
import { expectPresentationDownloadRequest } from '../helpers/presentationDownload'
import { deckUploadZip, pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2, withAresIds } from '../helpers/pilotV2Fixture'
import { saveBox, saveVersion } from '../helpers/saveBox'

const spec = { ...pilotDeckSpec(), goals_caption: 'Keep the equipment dry.' }

/** The tab stays chosen on every slide, and is Teacher notes again after a page load. */
const openTab = (page: Page, name: 'Teacher notes' | 'Words on the slide' | 'Details') =>
  page.getByRole('tab', { name }).click()

let fx: RoleFixture
let deckId: number
let sourceId: number
let withoutAidsId: number

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK} Lesson deck`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: fx.version.meta!.substrand_id!,
      lessonNumber: 1,
      importFingerprint: 'deck-editing-test',
    },
  })
  deckId = deck.id
  const withoutAids = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '0.9.0',
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
    },
  })
  withoutAidsId = withoutAids.id
  const source = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
      aids: [
        {
          kind: 'reference_sheet',
          title: 'Cell structures',
          slide: spec.slides[0]!.title,
          intro: 'Compare these cell structures.',
          sections: [{ text: 'Name a part of the cell.' }],
        },
      ],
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

test('a saved presentation opens with the slide list, preview and locked slide text', async ({
  page,
}) => {
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}/admin/collections/deck-versions/${withoutAidsId}`)
  const list = page.getByRole('navigation', { name: 'Slide list' })
  await expect(list).toBeVisible()
  await expect(list.getByRole('button')).toHaveCount(spec.slides.length + 1)
  const slideTitle = spec.slides[0]!.title
  await list.getByRole('button', { name: `1 · ${slideTitle}` }).click()
  await expect(
    page.getByTestId('quick-preview').getByText(slideTitle, { exact: true }),
  ).toBeVisible()
  await openTab(page, 'Words on the slide')
  const fields = page.getByRole('group', { name: 'On the slide' })
  await expect(fields.getByText(slideTitle, { exact: true })).toBeVisible()
  await expect(page.locator('.slide-editor textarea:enabled')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Show real slide' })).toBeVisible()
  await expect(page.getByText(/^Saved as version /)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Save as new version' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const titleInput = page.locator('#field-spec__slides__0__title')
  await expect(titleInput).toBeEnabled()
  await expect(titleInput).toHaveValue(slideTitle)
})

test('a Teacher with editing access saves presentation drafts from edit mode and from the bar', async ({
  page,
}) => {
  test.setTimeout(90_000)
  const lessonUrl = `${BASE}/lessons/${fx.plan.id}`
  const presentationMenu = page.getByRole('button', { name: 'Lesson 1 presentation' })
  const editLink = page.getByRole('link', { name: 'Edit presentation' })

  // A Teacher without editing access gets the presentation box inside the opened lesson (issue 922).
  await loginAs(page, fx, 'teacher')
  await page.goto(lessonUrl)
  await expect(presentationMenu).toHaveCount(0)
  await page.locator('#lesson-1 > summary').click()
  const box = page.locator('#lesson-1 .lesson-presentation')
  await expect(
    box.getByRole('button', { name: 'Download this presentation as PDF', exact: true }),
  ).toBeVisible()
  await expect(editLink).toHaveCount(0)

  await page.context().clearCookies()
  await loginAs(page, fx, 'editor')
  await page.goto(lessonUrl)
  await presentationMenu.click()
  await editLink.click()
  await expect(page).toHaveURL(new RegExp(`/admin/collections/deck-versions/${sourceId}\\?`))
  // By number, not title: the entry is named by the slide's CURRENT title, which this test changes.
  const firstSlide = page
    .getByRole('navigation', { name: 'Slide list' })
    .getByRole('button', { name: /^1 · / })
  const title = page.locator('#field-spec__slides__0__title')
  await expect(firstSlide).toHaveAccessibleName(`1 · ${spec.slides[0]!.title}`)
  await checkEditingBar(page)
  await firstSlide.click()
  await openTab(page, 'Words on the slide')
  const newTitle = 'A closer look at cells'
  await title.fill(newTitle)
  await page.getByRole('button', { name: 'Save as draft' }).click()
  await expect(page.getByRole('button', { name: 'Continue editing' })).toBeVisible()

  await page.goto(`${BASE}/manage?open=plans.drafts,presentations.drafts`)
  const presentationLink = `/admin/collections/deck-versions/${sourceId}?edit=1`
  await expect(page.locator('#panel-presentations-drafts')).toHaveText('Your drafts (1)')
  await expect(page.locator('#panel-plans-drafts')).toHaveText('Your drafts')
  expect(await page.locator(`a[href="${presentationLink}"]`).count()).toBe(2)
  const presentationName = `Lesson 1 · ${spec.lesson_title_short}`
  await expect(page.getByRole('link', { name: presentationName, exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Continue editing' }).click()
  const prompt = restorePrompt(page)
  await expect(prompt).toContainText(newTitle)
  await expect(prompt.getByRole('heading', { name: /^You have a draft from .+\.$/ })).toBeVisible()
  await expect(prompt.getByText("It's also in Manage, under Your drafts.")).toBeVisible()
  await expect(prompt.getByRole('link', { name: 'Exit edit mode' })).toBeVisible()
  await prompt.getByRole('button', { name: 'Edit my draft' }).click()
  await expect(prompt).toBeHidden()
  // The restored draft renames slide 1 in the list. Pick it again, whichever entry is shown now.
  await expect(firstSlide).toHaveAccessibleName(`1 · ${newTitle}`)
  await firstSlide.click()
  await openTab(page, 'Words on the slide')
  await expect(title).toHaveValue(newTitle)
  await saveVersion(page)
  await expect(page.locator('.lesson-controls__semver')).toHaveText('v1.0.1')
  await expect(page.getByText('Saved as version 1.0.1', { exact: true })).toBeVisible()
  await expect(firstSlide).toHaveAccessibleName(`1 · ${newTitle}`)
  const savedId = Number(new URL(page.url()).pathname.split('/').pop())
  const download = `/api/decks/${deckId}/download?deckVersion=${savedId}`
  // A same-origin fetch, not a link: Safari's link downloads lose the sign-in under strict CSRF.
  await expectPresentationDownloadRequest(
    page,
    page.getByRole('button', { name: 'Download PowerPoint' }),
    `${download}&as=pptx`,
  )
  await expectPresentationDownloadRequest(
    page,
    page.getByRole('button', { name: 'Teacher aids (.zip)' }),
    `${download}&as=aids`,
  )
  await page.goto(`${BASE}/manage?open=plans.mine,presentations.mine`)
  await expect(page.locator('#panel-presentations-mine')).toHaveText('Your saved versions (1)')
  await expect(page.locator('#panel-plans-mine')).toHaveText('Your saved versions')
  await expect(page.getByRole('link', { name: presentationName, exact: true })).toBeVisible()
  const continueEditing = page.getByRole('link', { name: 'Continue editing' })
  await expect(continueEditing).toHaveAttribute(
    'href',
    `/admin/collections/deck-versions/${savedId}?edit=1`,
  )
  await continueEditing.click()
  await expect(indicator(page)).toBeVisible()
  await firstSlide.click()
  await openTab(page, 'Words on the slide')

  const nextTitle = 'Looking at cells together'
  await title.fill(nextTitle)
  await page.getByRole('button', { name: 'Save as draft' }).click()
  await expect(page.getByRole('button', { name: 'Continue editing', exact: true })).toBeVisible()
  await saveVersion(page)
  await expect(page.locator('.lesson-controls__semver')).toHaveText('v1.0.2')
  await expect(page.getByText('Saved as version 1.0.2', { exact: true })).toBeVisible()
  await expect(firstSlide).toHaveAccessibleName(`1 · ${nextTitle}`)

  await page.goto(`${BASE}/manage?open=presentations.drafts`)
  await expect(page.locator('#panel-presentations-drafts')).toHaveText('Your drafts')
})

test('a teacher with editing access saves the goals caption and slide 3’s notes', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  await page.getByRole('button', { name: 'Lesson 1 presentation' }).click()
  await page.getByRole('link', { name: 'Edit presentation' }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/collections/deck-versions/${sourceId}\\?`))

  const list = page.getByRole('navigation', { name: 'Slide list' })
  await expect(list.getByRole('button')).toHaveCount(spec.slides.length + 1)
  await expect(list.getByRole('button').first()).toHaveAccessibleName('About this lesson')
  const thumbnailTitles = list.locator('.slide-editor__slide-title')
  await expect(thumbnailTitles).toHaveText(spec.slides.map((slide) => slide.title))
  await expect(thumbnailTitles.nth(2)).toBeVisible()
  await openTab(page, 'Words on the slide')
  const caption = page
    .getByRole('group', { name: 'Goals', exact: true })
    .getByLabel('Goals caption')
  await expect(caption).toHaveValue(spec.goals_caption)
  const newCaption = 'Wipe the table when you finish.'
  await caption.fill(newCaption)
  await list.getByRole('button', { name: `3 · ${spec.slides[2]!.title}` }).click()
  await expect(
    page.getByRole('heading', { name: `Slide 3 of ${spec.slides.length}` }),
  ).toBeVisible()
  await expect(page.locator('#field-spec__slides__0__title')).toHaveCount(0)
  // Phase is structure: shown as a locked value, not a control.
  await openTab(page, 'Details')
  await expect(page.locator('#field-spec__slides__2__phase')).toHaveCount(0)
  // The phase's name, not the stored code "observe".
  await expect(page.getByRole('group', { name: 'On the slide' })).toContainText('Observe')
  await openTab(page, 'Words on the slide')

  const preview = page.getByTestId('quick-preview')
  await expect(preview).toContainText(spec.slides[2]!.title)
  // A slide holding more than the 16:9 box shows scrolls inside it, and the box keeps its shape.
  const longTitle = Array.from({ length: 80 }, (_, i) => `Word${i}`).join(' ')
  await page.locator('#field-spec__slides__2__title').fill(longTitle)
  await expect(preview).toContainText('Word79')
  const box = await preview.evaluate((element) => ({
    ratio: element.getBoundingClientRect().width / element.getBoundingClientRect().height,
    overflows: element.scrollHeight > element.clientHeight,
    overflowY: getComputedStyle(element).overflowY,
  }))
  expect(box.ratio, JSON.stringify(box)).toBeCloseTo(16 / 9, 1)
  expect(box.overflows, JSON.stringify(box)).toBe(true)
  expect(box.overflowY).toBe('auto')
  const typedTitle = 'Talk to the person beside you'
  await page.locator('#field-spec__slides__2__title').fill(typedTitle)
  await expect(preview).toContainText(typedTitle)
  await expect(thumbnailTitles.nth(2)).toHaveText(typedTitle)
  await expect(page.getByText('Quick preview', { exact: false }).first()).toBeVisible()

  await openTab(page, 'Teacher notes')
  const notes = page.getByRole('group', { name: 'Speaker notes' })
  const say = notes.locator('#field-spec__slides__2__notes__say__0__value')
  const newNote = 'Ask each pair to agree on one idea before they share it.'
  await say.fill(newNote)
  await saveVersion(page)
  await expect(page).not.toHaveURL(new RegExp(`/deck-versions/${sourceId}\\?`))
  const savedId = Number(new URL(page.url()).pathname.split('/').pop())
  const saved = await fx.payload.findByID({ collection: 'deck-versions', id: savedId, depth: 0 })
  expect(saved.spec?.goals_caption).toBe(newCaption)
  expect(saved.spec?.slides?.[2]?.notes?.say?.[0]?.value).toBe(newNote)
  expect(saved.spec?.slides?.[2]?.title).toBe(typedTitle)
  expect(saved.spec?.slides?.[2]?.phase).toBe(spec.slides[2]!.phase)
})

test('a note, a title and a table cell edited in different tabs and slides are all saved', async ({
  page,
}) => {
  test.setTimeout(90_000)
  const table = pilotV2[9].spec.slides[3]!.blocks.find((block) => block.rows.length)!
  const withTable = {
    ...spec,
    slides: spec.slides.map((slide, index) =>
      index === 3 ? { ...slide, blocks: [table] } : slide,
    ),
  }
  const version = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deckId,
      subjectGrade: fx.subjectGrade.id,
      semver: '0.8.0',
      spec: storeDeckSpec(withTable) as DeckVersion['spec'],
    },
  })
  await page.setViewportSize({ width: 1366, height: 650 })
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}/admin/collections/deck-versions/${version.id}?edit=1`)
  await expect(indicator(page)).toBeVisible()
  const slide = (n: number) =>
    page
      .getByRole('navigation', { name: 'Slide list' })
      .getByRole('button', { name: new RegExp(`^${n} · `) })

  await slide(2).click()
  const note = page.getByLabel('Say 1', { exact: true })
  await note.fill('Write first. Talk later.')
  await openTab(page, 'Words on the slide')
  const title = page.getByLabel('Title', { exact: true })
  await title.fill('What happens inside the finger?')

  await page.getByRole('button', { name: 'Next slide' }).click()
  await page.getByRole('button', { name: 'Next slide' }).click()
  await expect(page.getByRole('heading', { name: /^Slide 4 of / })).toBeVisible()
  const cell = page.getByRole('textbox', { name: 'Block 1 · Row 2 · Column 3' })
  await expect(cell).toHaveValue(table.rows[1]![2]!)
  await cell.fill('Pale old leaves')
  await expect(page.getByTestId('quick-preview')).toContainText('Pale old leaves')

  // Everything typed is still there after moving between tabs and slides.
  await openTab(page, 'Details')
  await slide(2).click()
  await openTab(page, 'Words on the slide')
  await expect(title).toHaveValue('What happens inside the finger?')
  await openTab(page, 'Teacher notes')
  await expect(note).toHaveValue('Write first. Talk later.')

  await saveVersion(page)
  await expect(page).not.toHaveURL(new RegExp(`/deck-versions/${version.id}\\?`), {
    timeout: 60_000,
  })
  const savedId = Number(new URL(page.url()).pathname.split('/').pop())
  const saved = await fx.payload.findByID({ collection: 'deck-versions', id: savedId, depth: 0 })
  expect(saved.spec?.slides?.[1]?.notes?.say?.[0]?.value).toBe('Write first. Talk later.')
  expect(saved.spec?.slides?.[1]?.title).toBe('What happens inside the finger?')
  expect(saved.spec?.slides?.[3]?.blocks?.[0]?.rows?.[1]?.cells?.[2]?.value).toBe('Pale old leaves')
})

test('the slide list, the whole slide and the first notes fit a small laptop without scrolling', async ({
  page,
}) => {
  await loginAs(page, fx, 'editor')
  for (const [width, height] of [
    [1366, 650],
    [1280, 650],
    [1920, 940],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.goto(`${BASE}/admin/collections/deck-versions/${sourceId}?edit=1`)
    await expect(indicator(page)).toBeVisible()
    await page.getByRole('button', { name: 'Next slide' }).click()
    await expect(page.getByLabel('Do 1', { exact: true })).toBeVisible()
    const read = () =>
      page.evaluate(() => {
        const box = (selector: string) => {
          const { left, right, top, bottom } = document
            .querySelector(selector)!
            .getBoundingClientRect()
          return { left, right, top, bottom }
        }
        return {
          scrollY: window.scrollY,
          list: box('.slide-editor__list'),
          slide: box('.slide-editor__slide'),
          buttons: box('.slide-editor__preview-bar'),
          notes: box('.slide-editor__fields'),
          firstNote: box('#field-spec__slides__0__notes__do__0__value'),
          sideways: [
            '.slide-editor',
            '.slide-editor__list',
            '[role="tabpanel"]:not([hidden])',
          ].filter((selector) => {
            const element = document.querySelector(selector)!
            return element.scrollWidth > element.clientWidth
          }),
        }
      })
    // The columns take their height from the control bar once it has settled.
    await expect.poll(async () => (await read()).buttons.bottom).toBeLessThanOrEqual(height)
    const seen = await read()
    const all = `${width}px: ${JSON.stringify(seen)}`
    expect(seen.scrollY, all).toBe(0)
    expect(seen.sideways, all).toEqual([])
    for (const part of [seen.list, seen.slide, seen.buttons, seen.notes, seen.firstNote]) {
      expect(part.left, all).toBeGreaterThanOrEqual(0)
      expect(part.right, all).toBeLessThanOrEqual(width)
      expect(part.top, all).toBeGreaterThanOrEqual(0)
      expect(part.bottom, all).toBeLessThanOrEqual(height)
    }
    const slideWidth = seen.slide.right - seen.slide.left
    expect(slideWidth / (seen.slide.bottom - seen.slide.top), all).toBeCloseTo(16 / 9, 1)
    // Side by side, with the slide the widest of the three.
    expect(seen.list.right, all).toBeLessThanOrEqual(seen.slide.left)
    expect(seen.slide.right, all).toBeLessThanOrEqual(seen.notes.left)
    expect(slideWidth, all).toBeGreaterThan(seen.notes.right - seen.notes.left)
  }
})

test('a teacher with editing access edits a presentation on a phone', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 360, height: 800 })
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  await page.getByRole('button', { name: 'Lesson 1 presentation' }).click()
  await page.getByRole('link', { name: 'Edit presentation' }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/collections/deck-versions/${sourceId}\\?`))
  await expect(page.getByRole('dialog', { name: 'Editing needs a wider screen' })).toHaveCount(0)
  await expect(page.getByText('Editing is easier on a computer.', { exact: true })).toBeVisible()
  // The draft indicator renders only once the browser has started the edit session, so the page
  // is hydrated and the editor has stopped settling before the slide list is tapped.
  await expect(indicator(page)).toBeVisible()

  // At 360 px the titles wrap above the fields without horizontal scroll.
  const list = page.getByRole('navigation', { name: 'Slide list' })
  await expect(list.locator('.slide-editor__thumb').first()).toBeHidden()
  await list.getByRole('button', { name: `3 · ${spec.slides[2]!.title}` }).click()
  await expect(
    page.getByRole('heading', { name: `Slide 3 of ${spec.slides.length}` }),
  ).toBeVisible()
  // Measured in ONE frame: two separate `boundingBox()` calls can straddle a scroll, and then
  // compare positions from two different scroll offsets.
  const layout = await page.evaluate(() => {
    const box = (selector: string) => {
      const rect = document.querySelector(selector)!.getBoundingClientRect()
      return { top: Math.round(rect.top), bottom: Math.round(rect.bottom) }
    }
    const list = document.querySelector('.slide-editor__list')!
    return {
      strip: box('.slide-editor__list'),
      fields: box('.slide-editor__fields'),
      clientWidth: list.clientWidth,
      scrollWidth: list.scrollWidth,
    }
  })
  const seen = JSON.stringify(layout)
  expect(layout.scrollWidth, `slide list fits its width: ${seen}`).toBe(layout.clientWidth)
  expect(layout.strip.bottom, `slide list sits above the fields: ${seen}`).toBeLessThanOrEqual(
    layout.fields.top,
  )
  // Above the fields the preview is kept small by its width, so it stays 16:9.
  const shape = await page
    .getByTestId('quick-preview')
    .evaluate((element) => element.getBoundingClientRect())
  expect(shape.width / shape.height, JSON.stringify(shape)).toBeCloseTo(16 / 9, 1)
  const say = page.locator('#field-spec__slides__2__notes__say__0__value')
  const newNote = 'Give each pair one minute to agree.'
  await say.fill(newNote)
  await saveVersion(page)
  await expect(page).not.toHaveURL(new RegExp(`/deck-versions/${sourceId}\\?`))
  const savedId = Number(new URL(page.url()).pathname.split('/').pop())
  const saved = await fx.payload.findByID({ collection: 'deck-versions', id: savedId, depth: 0 })
  expect(saved.spec?.slides?.[2]?.notes?.say?.[0]?.value).toBe(newNote)
})

test('no role is offered a way to add, remove or move slides or their parts', async ({ page }) => {
  for (const role of ['editor', 'subjectAdmin', 'siteAdmin'] as const) {
    await page.context().clearCookies()
    await loginAs(page, fx, role)
    await page.goto(`${BASE}/admin/collections/deck-versions/${sourceId}?edit=1`)
    const list = page.getByRole('navigation', { name: 'Slide list' })
    await expect(list.getByRole('button').first()).toBeVisible()
    for (let entry = 0; entry < 3; entry++) {
      await list.getByRole('button').nth(entry).click()
      const editor = page.locator('.slide-editor')
      await expect(
        editor.getByRole('button', { name: /add|remove|delete|duplicate|move|copy|paste/i }),
      ).toHaveCount(0)
      await expect(
        page.locator('.array-actions, .array-field__add-row, .collapsible__drag'),
      ).toHaveCount(0)
    }
    // Administrators may change answer keys and minutes; a teacher with editing access sees them locked.
    await list.getByRole('button', { name: `2 · ${spec.slides[1]!.title}` }).click()
    const minutes = page.locator('#field-spec__slides__1__minutes')
    const answerKey = page.locator('#field-spec__slides__1__notes__answer_key__0__value')
    await expect(page.getByText('Answer key', { exact: true })).toBeVisible()
    await expect(answerKey).toHaveCount(role === 'editor' ? 0 : 1)
    await openTab(page, 'Words on the slide')
    await expect(page.getByText('Minutes', { exact: true })).toBeVisible()
    await expect(minutes).toHaveCount(role === 'editor' ? 0 : 1)
  }
})

test('a CFU slide shows its question and options locked, and its answer key only to administrators (issue 718)', async ({
  page,
}) => {
  test.setTimeout(90_000)
  const ninth = structuredClone(pilotV2[9].spec)
  const check = ninth.slides[6]!.cfu!
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK} Lesson deck with a check`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: fx.version.meta!.substrand_id!,
      lessonNumber: 3,
      importFingerprint: 'deck-cfu-test',
    },
  })
  const withCheck = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      spec: storeDeckSpec(ninth) as DeckVersion['spec'],
    },
  })
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: withCheck.id },
  })
  for (const role of ['editor', 'subjectAdmin'] as const) {
    await page.context().clearCookies()
    await loginAs(page, fx, role)
    await page.goto(`${BASE}/admin/collections/deck-versions/${withCheck.id}?edit=1`)
    await page
      .getByRole('navigation', { name: 'Slide list' })
      .getByRole('button', { name: `7 · ${ninth.slides[6]!.title}` })
      .click()
    // LOOK FOR (row 3) holds part 1's answer key; DO (row 2) is everyone's.
    const notesRow = (n: number) =>
      page.locator(`#field-spec__slides__6__notes__ordered__${n}__items__0__value`)
    await expect(notesRow(2)).toHaveCount(role === 'editor' ? 0 : 1)
    await expect(notesRow(1)).toHaveCount(1)
    await openTab(page, 'Details')
    const cfu = page.getByRole('group', { name: 'Check for understanding', exact: true })
    await expect(cfu).toContainText(check.question)
    for (const option of check.options) await expect(cfu).toContainText(option)
    await expect(cfu.locator('textarea, input, select')).toHaveCount(0)
    const preview = page.getByTestId('quick-preview')
    await expect(preview).toContainText(check.question)
    for (const option of check.options) await expect(preview).toContainText(option)
  }
})

test('teacher aids fit at 320 px and follow the selected deck version', async ({ page }) => {
  await loginAs(page, fx, 'editor')
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  await page.getByRole('button', { name: 'Lesson 1 presentation' }).click()
  const menu = page.locator('.doc-disclosure-row:has(> details[data-lesson="1"]) .share-menu')
  for (const name of [
    'Download this presentation as PDF',
    'Download this presentation as PPTX',
    'Download teacher aids (.zip)',
    'Edit presentation',
  ]) {
    const item = menu.getByRole(name === 'Edit presentation' ? 'link' : 'button', {
      name,
      exact: true,
    })
    await expect(item).toBeVisible()
    const { left, right } = await item.evaluate((el) => {
      const { left, right } = el.getBoundingClientRect()
      return { left, right }
    })
    expect(left).toBeGreaterThanOrEqual(0)
    expect(right).toBeLessThanOrEqual(320)
  }

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(
    `${BASE}/admin/collections/deck-versions/${sourceId}?planVersion=${fx.version.id}`,
  )
  const versionPicker = page.getByRole('combobox', { name: 'Presentation version' })
  const aids = page.getByRole('button', { name: 'Teacher aids (.zip)' })
  await expectPresentationDownloadRequest(
    page,
    aids,
    `/api/decks/${deckId}/download?deckVersion=${sourceId}&planVersion=${fx.version.id}&as=aids`,
  )
  await versionPicker.selectOption(String(withoutAidsId))
  // The picker navigates client-side: wait for the chosen version before clicking its download.
  await expect(page).toHaveURL(new RegExp(`/deck-versions/${withoutAidsId}\\?`))
  // A version without handouts still offers its teacher notes (issue 1315).
  await expectPresentationDownloadRequest(
    page,
    aids,
    `/api/decks/${deckId}/download?deckVersion=${withoutAidsId}&planVersion=${fx.version.id}&as=aids`,
  )
})

test('a subject-grade administrator can delete another person’s non-Official presentation version', async ({
  page,
}) => {
  const version = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deckId,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.1.0',
      author: fx.users.editor.id,
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
    },
  })
  await loginAs(page, fx, 'subjectAdmin')
  await page.goto(`${BASE}/manage?open=presentations.versions`)
  const presentations = await panelRegion(page, 'Presentations')
  await expect(presentations.locator(':scope > .lp-accordion > h4 button')).toHaveText([
    'Your saved versions',
    'Your drafts',
    'Delete individual versions',
  ])
  const cleanup = await panelRegion(page, 'Delete individual versions')
  await expect(cleanup).toBeVisible()
  const candidate = cleanup.getByRole('listitem').filter({ hasText: 'Version 1.1.0' })
  await expect(candidate).toContainText(fx.users.editor.name)
  await expect(candidate.getByRole('link')).toHaveAttribute(
    'href',
    `/admin/collections/deck-versions/${version.id}?edit=1`,
  )
  await expect(cleanup.getByRole('listitem').filter({ hasText: 'Version 1.0.0' })).toHaveCount(0)

  page.once('dialog', (dialog) => dialog.accept())
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.request().method() === 'DELETE' &&
        new URL(res.url()).pathname === `/api/deck-versions/${version.id}`,
    ),
    candidate.getByRole('button', { name: 'Delete', exact: true }).click(),
  ])
  expect(response.ok()).toBe(true)
  await expect(candidate).toHaveCount(0)
  await expect(cleanup.getByRole('listitem').filter({ hasText: 'Version 0.9.0' })).toBeVisible()
})

test('a Site administrator can find a presentation missing its Official version', async ({
  page,
}) => {
  const presentation = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK}Presentation without an Official version`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: fx.version.meta!.substrand_id!,
      lessonNumber: 2,
      importFingerprint: 'presentation-repair-test',
    },
  })
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/manage?open=presentations.repair`)
  const presentations = await panelRegion(page, 'Presentations')
  await expect(presentations.locator(':scope > .lp-accordion > h4 button')).toHaveText([
    'Your saved versions',
    'Your drafts',
    'Delete a presentation (all versions)',
    'Delete individual versions',
    'Set an Official version',
  ])
  const repair = await panelRegion(page, 'Set an Official version')
  await expect(
    repair.getByRole('link', { name: `Lesson 2 · ${presentation.title}` }),
  ).toHaveAttribute('href', `/admin/collections/decks/${presentation.id}`)
})

test('the real slide names a far too long title, and Save as new version refuses it until it fits', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1366, height: 768 })
  // The pilot lesson plan and the pilot slides with their pictures, as an administrator uploads them.
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK} Real slide plan`, subjectGrade: fx.subjectGrade.id },
  })
  const planVersion = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      // With ARES IDs: the builder refuses lesson data without them (issue 712).
      ...rawToBundle(withAresIds(pilotBundle)),
      title: `${MARK} Real slide plan v1.0.0`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: planVersion.id },
  })
  await loginAs(page, fx, 'subjectAdmin')
  const zip = await deckUploadZip({ 1: spec })
  const cookies = await page.context().cookies(BASE)
  const report = await importDeckFixture(
    aresUploadRequest(BASE, {
      Origin: new URL(BASE).origin,
      Cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; '),
    }),
    [zip],
    plan.id,
  )
  expect(report.imported).toContain(report.rows.find(({ kind }) => kind === 'lesson-deck')?.id)
  const deck = await fixtureDeck(fx.payload, plan.id, 1)
  const versionId = relId(deck.officialVersion)!

  await page.context().clearCookies()
  await loginAs(page, fx, 'editor')
  // As the lesson page's Edit opens it: the real slide and the save check use that plan version.
  await page.goto(
    `${BASE}/admin/collections/deck-versions/${versionId}?edit=1&planVersion=${planVersion.id}`,
  )
  await expect(indicator(page)).toBeVisible()
  await openTab(page, 'Words on the slide')
  // A check for understanding is drawn with a fixed banner in place of its title.
  const titled = spec.slides.findIndex((slide) => !slide.check_for_understanding)
  const list = page.getByRole('navigation', { name: 'Slide list' })
  await list.getByRole('button', { name: `${titled + 1} · ${spec.slides[titled]!.title}` }).click()
  const title = page.locator(`#field-spec__slides__${titled}__title`)
  const longTitle = Array.from({ length: 12 }, () => 'a very long slide title').join(' ')
  const tooLong = `Slide ${titled + 1} · ${longTitle}: The title is too long for two lines.`
  await title.fill(longTitle)

  const built = page.waitForResponse((response) => response.url().includes('/real-slide?'))
  await page.getByRole('button', { name: 'Show real slide' }).click()
  await expect(page.getByTestId('builder-messages')).toContainText(tooLong, { timeout: 60_000 })
  // On a small laptop the whole quick preview and, below it, the link are on the screen together.
  const quickPreview = page.getByTestId('quick-preview')
  const realLink = page.getByRole('link', { name: 'Open the real slide, opens in a new tab' })
  await expect(quickPreview).toContainText('a very long slide title')
  await expect(quickPreview).toBeInViewport({ ratio: 1 })
  await expect(realLink).toBeInViewport({ ratio: 1 })
  const previewBox = (await quickPreview.boundingBox())!
  expect((await realLink.boundingBox())!.y).toBeGreaterThanOrEqual(previewBox.y + previewBox.height)
  // The slide the browser received is the selected slide's page, drawn as it downloads.
  const answer = (await (await built).json()) as { pdf: string }
  const slide = await PDFDocument.load(Buffer.from(answer.pdf, 'base64'))
  expect(slide.getPageCount()).toBe(1)
  const { width, height } = slide.getPage(0).getSize()
  expect(width / height).toBeCloseTo(16 / 9, 1)
  // The admin CSP lets no PDF show inside the page, so it opens in a new tab. A check that an
  // <object> exists would pass even where the browser refuses to draw it, so the tab itself is
  // checked below. (A fetch of the blob from the page failed in CI: "Failed to fetch".)
  await expect(page.locator('.slide-editor').locator('object, embed, iframe')).toHaveCount(0)
  const href = await realLink.getAttribute('href')
  expect(href).toMatch(/^blob:/)
  const [tab] = await Promise.all([page.waitForEvent('popup'), realLink.click()])
  // The tab must show the slide, not an error page or a blank one: it has to land on this blob
  // (an error page leaves a chrome-error URL), and the screenshot has to differ across its pixels.
  // A blank tab is one colour; a drawn PDF page is not.
  await expect.poll(() => tab.url(), { timeout: 30_000 }).toBe(href!)
  await expect
    .poll(
      async () => {
        const { channels } = await sharp(await tab.screenshot()).stats()
        return Math.max(...channels.map((channel) => channel.stdev))
      },
      { timeout: 60_000 },
    )
    .toBeGreaterThan(5)
  await tab.close()

  await saveVersion(page)
  const refusal = saveBox(page).getByRole('alert')
  await expect(refusal).toContainText('Not saved. Fix these first', { timeout: 60_000 })
  await expect(refusal).toContainText(tooLong)
  await saveBox(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(page).toHaveURL(new RegExp(`/deck-versions/${versionId}\\?`))

  // Shortened, it saves.
  await title.fill('Cells up close')
  await expect(page.getByTestId('quick-preview')).toContainText('Cells up close')
  await saveVersion(page)
  await expect(page).not.toHaveURL(new RegExp(`/deck-versions/${versionId}\\?`), {
    timeout: 60_000,
  })
  const savedId = Number(new URL(page.url()).pathname.split('/').pop())
  const saved = await fx.payload.findByID({ collection: 'deck-versions', id: savedId, depth: 0 })
  expect(saved.spec?.slides?.[titled]?.title).toBe('Cells up close')
})

test('bad minutes and a wrong total disable Save as new version until they are fixed', async ({
  page,
}) => {
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK} Minutes plan`, subjectGrade: fx.subjectGrade.id },
  })
  const planVersion = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...rawToBundle(withAresIds(pilotBundle)),
      title: `${MARK} Minutes plan v1.0.0`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
    } as never,
  })
  // Lesson 2 of the pilot plan is 80 minutes. The slides are timed for 40, so slide 1 gets the rest.
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK} Minutes deck`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: planVersion.meta!.substrand_id!,
      lessonNumber: 2,
      importFingerprint: 'deck-minutes-test',
    },
  })
  const right = spec.slides[0]!.minutes + 40
  const version = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      spec: storeDeckSpec({
        ...spec,
        slides: spec.slides.map((slide, index) =>
          index === 0 ? { ...slide, minutes: right } : slide,
        ),
      }) as DeckVersion['spec'],
    },
  })
  await loginAs(page, fx, 'subjectAdmin')
  await page.goto(
    `${BASE}/admin/collections/deck-versions/${version.id}?edit=1&planVersion=${planVersion.id}`,
  )
  await expect(indicator(page)).toBeVisible()
  await page
    .getByRole('navigation', { name: 'Slide list' })
    .getByRole('button', { name: /^1 · / })
    .click()
  await openTab(page, 'Words on the slide')
  const editor = page.locator('.slide-editor')
  const reason = page.locator('.lesson-controls').getByRole('status')
  const save = page.getByRole('button', { name: 'Save as new version' })
  const minutes = page.locator('#field-spec__slides__0__minutes')
  // The first answer waits for a build of the saved version.
  await expect(editor.getByText('Slides: 80 of 80 minutes', { exact: true })).toBeVisible({
    timeout: 60_000,
  })

  for (const bad of ['-2', '2.5']) {
    await minutes.fill(bad)
    await expect(save).toBeDisabled()
    await expect(
      reason.filter({ hasText: 'Slide 1: Minutes must be a whole number, 0 or more.' }),
    ).toBeVisible()
    await minutes.fill(String(right))
    await expect(save).toBeEnabled()
  }

  await minutes.fill(String(right + 1))
  const wrongTotal =
    "The slides' minutes add up to 81, but the lesson is 80 minutes. Make them match."
  await expect(editor.getByText('Slides: 81 of 80 minutes', { exact: true })).toBeVisible()
  await expect(editor.getByText(wrongTotal, { exact: true })).toBeVisible()
  await expect(reason.filter({ hasText: wrongTotal })).toBeVisible()
  await expect(save).toBeDisabled()

  await minutes.fill(String(right))
  await expect(editor.getByText('Slides: 80 of 80 minutes', { exact: true })).toBeVisible()
  await expect(page.getByText(wrongTotal)).toHaveCount(0)
  await expect(save).toBeEnabled()
})

test('long version headings wrap on a laptop and the bar stays usable', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 900 })
  const title = 'How cells work together to help living things grow and respond to change '
    .repeat(3)
    .trim()
  const plan = await createVersionFixture(fx.payload, {
    planId: fx.plan.id,
    subjectGradeId: fx.subjectGrade.id,
    semver: '1.0.99',
    title,
  })
  const deck = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deckId,
      subjectGrade: fx.subjectGrade.id,
      semver: '0.9.1',
      spec: storeDeckSpec({ ...spec, lesson_title_short: title }) as DeckVersion['spec'],
    },
  })
  await loginAs(page, fx, 'editor')
  for (const [collection, id, name, kind] of [
    ['lesson-bundle-versions', plan.id, plan.title, 'Lesson plan'],
    ['deck-versions', deck.id, title, 'Presentation'],
  ] as const) {
    await page.goto(`${BASE}/admin/collections/${collection}/${id}`)
    const heading = page.locator('.lesson-controls__title')
    const tab = `${name} · ${kind} — Content Manager`
    await expect(heading).toHaveText(`Viewing: ${name}`)
    await expect(page).toHaveTitle(tab)
    await expect
      .poll(() =>
        heading.evaluate((el) =>
          Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)),
        ),
      )
      .toBe(2)

    // The star changes before router.refresh() commits. Wait for the refreshed metadata itself.
    const oldTitle = await page.locator('head > title').evaluateHandle((element) => element)
    await page.getByRole('button', { name: 'Add to favourites' }).click()
    await expect(page.getByRole('button', { name: 'Remove from favourites' })).toBeVisible()
    await expect.poll(() => oldTitle.evaluate((element) => element.isConnected)).toBe(false)
    await oldTitle.dispose()
    await expect(page).toHaveTitle(tab)

    const edit = page.getByRole('button', { name: 'Edit', exact: true })
    if (collection === 'deck-versions') {
      const picker = page.getByRole('combobox', { name: 'Presentation version' })
      await expect(picker).toBeEnabled()
      const download = page.getByRole('button', { name: 'Download PowerPoint' })
      expect((await picker.boundingBox())?.height).toBe((await download.boundingBox())?.height)
      await picker.selectOption(String(sourceId))
      await expect(page).toHaveTitle(`${spec.lesson_title_short} · Presentation — Content Manager`)
      await page.goBack()
      await expect(page).toHaveTitle(tab)
    }

    await edit.click()
    await expect(heading).toHaveText(name)
    await expect(page).toHaveTitle(tab)
    await expect(page.getByRole('button', { name: 'Save as new version' })).toBeVisible()
    await checkEditingBar(page)
  }

  await page.context().clearCookies()
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/admin/collections/lesson-bundle-versions/${plan.id}`)
  await expect(page.locator('.lesson-controls__title')).toHaveCount(0)
  await expect(page).not.toHaveTitle(new RegExp(title))
})
