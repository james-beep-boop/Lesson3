import { expect, test } from '@playwright/test'

import { storeDeckSpec } from '../../src/decks/storage'
import type { DeckVersion } from '../../src/payload-types'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { restorePrompt } from '../helpers/editRecoveryUi'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { panelRegion } from '../helpers/manageUi'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const spec = pilotDeckSpec()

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

test('a teacher with editing access restores a slide draft and saves version 1.0.1', async ({
  page,
}) => {
  test.setTimeout(90_000)
  const lessonUrl = `${BASE}/lessons/${fx.plan.id}`
  const presentationMenu = page.getByRole('button', { name: 'Lesson 1 presentation' })
  const editLink = page.getByRole('link', { name: 'Edit presentation' })

  await loginAs(page, fx, 'teacher')
  await page.goto(lessonUrl)
  await presentationMenu.click()
  await expect(page.getByRole('link', { name: 'Download — PDF' })).toBeVisible()
  await expect(editLink).toHaveCount(0)

  await page.context().clearCookies()
  await loginAs(page, fx, 'editor')
  await page.goto(lessonUrl)
  await presentationMenu.click()
  await editLink.click()
  await expect(page).toHaveURL(new RegExp(`/admin/collections/deck-versions/${sourceId}\\?`))
  const showSlides = page.locator('#field-spec__slides').getByRole('button', { name: 'Show All' })
  const title = page.locator('#field-spec__slides__0__title')
  await showSlides.click()
  await expect(
    page.locator('#field-spec__slides').getByRole('button', { name: 'Add Slide' }),
  ).toBeHidden()
  const newTitle = 'A closer look at cells'
  await title.fill(newTitle)
  await page.getByRole('button', { name: 'Save as draft' }).click()
  await expect(page.getByRole('button', { name: 'Continue editing' })).toBeVisible()

  await page.goto(`${BASE}/admin?open=plans.drafts,presentations.drafts`)
  const presentationLink = `/admin/collections/deck-versions/${sourceId}?edit=1`
  await expect(page.locator('#panel-presentations-drafts')).toHaveText('Your drafts (1)')
  await expect(page.locator('#panel-plans-drafts')).toHaveText('Your drafts')
  expect(await page.locator(`a[href="${presentationLink}"]`).count()).toBe(2)
  await page.getByRole('link', { name: 'Continue editing' }).click()
  const prompt = restorePrompt(page)
  await expect(prompt).toContainText(newTitle)
  await prompt.getByRole('button', { name: 'Restore my draft' }).click()
  await expect(prompt).toBeHidden()
  if (!(await title.isVisible())) await showSlides.click()
  await expect(title).toHaveValue(newTitle)
  await page.getByRole('button', { name: 'Save as new version' }).click()
  await expect(page.locator('.lesson-controls__semver')).toHaveText('v1.0.1')
  const savedId = Number(new URL(page.url()).pathname.split('/').pop())
  const download = `/api/decks/${deckId}/download?deckVersion=${savedId}`
  await expect(page.getByRole('link', { name: 'Download PowerPoint' })).toHaveAttribute(
    'href',
    `${download}&as=pptx`,
  )
  await expect(page.getByRole('link', { name: 'Teacher aids (.zip)' })).toHaveAttribute(
    'href',
    `${download}&as=aids`,
  )
  await page.goto(`${BASE}/admin?open=plans.mine,presentations.mine`)
  await expect(page.locator('#panel-presentations-mine')).toHaveText('Your saved versions (1)')
  await expect(page.locator('#panel-plans-mine')).toHaveText('Your saved versions')
  await expect(page.getByRole('link', { name: 'Continue editing' })).toHaveAttribute(
    'href',
    `/admin/collections/deck-versions/${savedId}?edit=1`,
  )
})

test('teacher aids fit at 320 px and follow the selected deck version', async ({ page }) => {
  await loginAs(page, fx, 'editor')
  await page.setViewportSize({ width: 320, height: 800 })
  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  await page.getByRole('button', { name: 'Lesson 1 presentation' }).click()
  const menu = page.locator('.doc-disclosure-row:has(> details[data-lesson="1"]) .share-menu')
  for (const name of [
    'Download — PDF',
    'Download — PowerPoint',
    'Download teacher aids (.zip)',
    'Edit presentation',
  ]) {
    const link = menu.getByRole('link', { name })
    await expect(link).toBeVisible()
    const { left, right } = await link.evaluate((el) => {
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
  const aids = page.getByRole('link', { name: 'Teacher aids (.zip)' })
  await expect(aids).toHaveAttribute(
    'href',
    `/api/decks/${deckId}/download?deckVersion=${sourceId}&planVersion=${fx.version.id}&as=aids`,
  )
  await versionPicker.selectOption(String(withoutAidsId))
  await expect(page.getByRole('link', { name: 'Download PDF' })).toHaveAttribute(
    'href',
    `/api/decks/${deckId}/download?deckVersion=${withoutAidsId}&planVersion=${fx.version.id}&as=pdf`,
  )
  await expect(aids).toHaveCount(0)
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
  await page.goto(`${BASE}/admin?open=presentations.versions`)
  const presentations = await panelRegion(page, 'Presentations')
  await expect(presentations.locator(':scope > .lp-accordion > h3 button')).toHaveText([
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
  await page.goto(`${BASE}/admin?open=presentations.repair`)
  const presentations = await panelRegion(page, 'Presentations')
  await expect(presentations.locator(':scope > .lp-accordion > h3 button')).toHaveText([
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
