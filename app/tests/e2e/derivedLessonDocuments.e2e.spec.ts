import { expect, test } from '@playwright/test'

import {
  derivedLessonFixture,
  FIRST_LESSON,
  FIRST_PRESENTATION,
  QUICK_CHECK,
  SECOND_LESSON,
} from '../helpers/derivedLessonFixture'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { expectPresentationDownloadRequest } from '../helpers/presentationDownload'
import { saveBoxButton, saveVersion } from '../helpers/saveBox'

let fx: RoleFixture
let fixture: Awaited<ReturnType<typeof derivedLessonFixture>>

test.beforeAll(async () => {
  test.setTimeout(120_000)
  fx = await setupRoleFixture()
  fixture = await derivedLessonFixture(fx)
})

test.afterAll(async () => {
  await fx?.teardown()
})

test('an administrator confirms a move and finds the presentation under the same lesson title', async ({
  page,
}) => {
  await loginAs(page, fx, 'subjectAdmin')
  await page.goto(`${BASE}/admin/collections/lesson-bundle-versions/${fixture.source.id}?edit=1`)
  const save = page.getByRole('button', { name: 'Save as new version', exact: true })
  await expect(save).toBeVisible()

  const first = page.locator('#lessons-row-0')
  await expect(first).toContainText(FIRST_LESSON)
  await first
    .locator(':scope > .collapsible > .collapsible__toggle-wrap .array-actions__button')
    .click()
  await page.getByRole('button', { name: 'Move Down', exact: true }).click()
  await expect(first).toContainText(SECOND_LESSON)
  await saveVersion(page)
  const warning = page.getByRole('dialog', { name: 'This save affects these documents' })
  await expect(warning).toBeVisible()
  await expect(
    warning.getByText(`Lesson 1 presentation · ${FIRST_PRESENTATION} and its teacher aids`).first(),
  ).toBeVisible()
  await expect(warning.getByText(QUICK_CHECK, { exact: true })).toBeVisible()
  await expect(warning.getByText(/Cells and membranes will move to Lesson 2/)).toBeVisible()

  // Go back leaves the edits in place and the stored attachment untouched.
  await warning.getByRole('button', { name: 'Go back' }).click()
  await expect(warning).toBeHidden()
  await expect(first).toContainText(SECOND_LESSON)
  const deck = await fx.payload.findByID({ collection: 'decks', id: fixture.deckId, depth: 0 })
  expect(deck.lessonNumber).toBe(1)

  // The save box is back, to save again or to cancel.
  await saveBoxButton(page).click()
  await expect(warning).toBeVisible()
  const saved = page.waitForResponse((res) => res.url().includes('/save-as-new') && res.ok())
  await warning.getByRole('button', { name: 'Confirm and save version' }).click()
  const { id } = await (await saved).json()
  await expect(page).toHaveURL(new RegExp(`lesson-bundle-versions/${id}`))

  await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${id}`)
  const sameLesson = page.locator('.doc-disclosure-row').filter({
    has: page.locator('summary', { hasText: FIRST_LESSON }),
  })
  await expect(sameLesson.getByRole('button', { name: 'Lesson 2 presentation' })).toBeVisible()
  await sameLesson.getByRole('button', { name: 'Lesson 2 presentation' }).click()
  await expectPresentationDownloadRequest(
    page,
    sameLesson.getByRole('button', { name: 'Download this presentation as PPTX', exact: true }),
    `/api/decks/${fixture.deckId}/download?planVersion=${id}&deckVersion=${deck.officialVersion}&as=pptx`,
  )
})
