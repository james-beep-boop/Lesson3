/**
 * Issue 740: a saved presentation version can be made Official from its version view. Only a
 * subject-grade administrator (or a Site administrator) is offered it, also in the edit mode that
 * Manage → Presentations opens a saved version in. The lesson page's Presentation download then
 * uses that version.
 */
import { expect, test, type Page } from '@playwright/test'

import { storeDeckSpec } from '../../src/decks/storage'
import { relId } from '../../src/lib/relId'
import type { DeckVersion } from '../../src/payload-types'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import {
  createVersionFixture,
  MARK,
  setClassroomManager,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { panelRegion } from '../helpers/manageUi'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { expectPresentationDownloadRequest } from '../helpers/presentationDownload'

const spec = pilotDeckSpec()

let fx: RoleFixture
let deckId: number
let teacherVersionId: number
let previousOfficialId: number

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK} Make Official deck`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: fx.version.meta!.substrand_id!,
      lessonNumber: 1,
      importFingerprint: 'presentation-make-official-test',
    },
  })
  deckId = deck.id
  const official = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
    },
  })
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: official.id },
  })
  previousOfficialId = official.id
  // A teacher's saved version: Not Official.
  const saved = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.1',
      author: fx.users.editor.id,
      sourceVersion: official.id,
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
    },
  })
  teacherVersionId = saved.id
})

test.afterAll(async () => {
  await fx?.teardown()
})

const officialBadge = (page: Page) => page.locator('.lesson-controls__official')

test('a teacher with editing access is not offered Make Official on a presentation version', async ({
  page,
}) => {
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}/admin/collections/deck-versions/${teacherVersionId}`)
  await expect(officialBadge(page)).toHaveText('Not Official')
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Make Official' })).toHaveCount(0)
  // Nor in edit mode, where Manage's links open a saved version.
  await page.goto(`${BASE}/admin/collections/deck-versions/${teacherVersionId}?edit=1`)
  await expect(page.getByRole('button', { name: 'Save as new version' })).toBeVisible()
  await expect(officialBadge(page)).toHaveText('Not Official')
  await expect(page.getByRole('button', { name: 'Make Official' })).toHaveCount(0)
})

test('a subject-grade administrator makes a teacher’s presentation version Official', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await loginAs(page, fx, 'subjectAdmin')
  // The route the guides give: Manage → Presentations. Its link opens the version in edit mode.
  await page.goto(`${BASE}/manage?open=presentations.versions`)
  const cleanup = await panelRegion(page, 'Delete individual versions')
  const candidate = cleanup.getByRole('listitem').filter({ hasText: 'Version 1.0.1' })
  await candidate.getByRole('link').click()
  await expect(page).toHaveURL(
    new RegExp(`/admin/collections/deck-versions/${teacherVersionId}\\?edit=1`),
  )
  await expect(page.getByRole('button', { name: 'Save as new version' })).toBeVisible()
  await expect(officialBadge(page)).toHaveText('Not Official')
  await expect(page.getByRole('button', { name: 'Make Official' })).toBeEnabled()

  const previousSetting = await setClassroomManager(fx.payload, true)
  try {
    await page.reload()
    await page.getByRole('button', { name: 'Make Official', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Make this the Official version?' })
    await expect(dialog.getByRole('checkbox')).toHaveCount(0)
    await expect(dialog).toContainText(
      'Classroom Navigator shows this version only after a Site administrator marks it as approved by the curation committee.',
    )
    const [response] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname === `/api/deck-versions/${teacherVersionId}/make-official`,
      ),
      dialog.getByRole('button', { name: 'Make Official' }).click(),
    ])
    expect(response.ok(), await response.text()).toBe(true)
  } finally {
    await setClassroomManager(fx.payload, previousSetting)
  }

  await expect(officialBadge(page)).toHaveText('Official version')
  await expect(page.getByRole('button', { name: 'Make Official' })).toHaveCount(0)
  const deck = await fx.payload.findByID({ collection: 'decks', id: deckId, depth: 0 })
  expect(relId(deck.officialVersion)).toBe(teacherVersionId)
  // Issue 1052: the previous Official is still there, not moved to Recently deleted.
  const previous = await fx.payload.find({
    collection: 'deck-versions',
    where: { id: { equals: previousOfficialId } },
    depth: 0,
  })
  expect(previous.totalDocs).toBe(1)

  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  await page.getByRole('button', { name: 'Lesson 1 presentation' }).click()
  await expectPresentationDownloadRequest(
    page,
    page.getByRole('button', { name: 'Download this presentation as PDF' }),
    `/api/decks/${deckId}/download?planVersion=${fx.version.id}&deckVersion=${teacherVersionId}&as=pdf`,
  )
})

test('a Site administrator makes an edited lesson plan Official with curation approval', async ({
  page,
}) => {
  const edited = await createVersionFixture(fx.payload, {
    planId: fx.plan.id,
    subjectGradeId: fx.subjectGrade.id,
    semver: '1.0.3',
    authorId: fx.users.editor.id,
    title: 'Edited plan for curation',
  })
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${edited.id}`)
  await page.getByRole('button', { name: 'Make Official', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Make this the Official version?' })
  const approval = dialog.getByRole('checkbox', { name: 'Approved by the curation committee' })
  await expect(approval).not.toBeChecked()
  await expect(dialog.getByLabel('Decision date or number')).toHaveCount(0)
  await approval.check()
  await dialog.getByLabel('Decision date or number').fill('Decision 17')
  await dialog.getByRole('button', { name: 'Make Official' }).click()
  const label = page.locator('.lesson-context .curation-approval-label')
  await expect(label).toContainText('Approved by the curation committee')
  await expect(label).toContainText(fx.users.siteAdmin.name!)
  await expect(page.locator('.lesson-context .official-tag')).toContainText('Official')

  await page.setViewportSize({ width: 360, height: 800 })
  await expect(label).toBeVisible()
  const box = (await label.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(360)
})
