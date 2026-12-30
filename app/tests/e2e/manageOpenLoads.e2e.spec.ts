/**
 * Issue 958: Manage's heavy panels fill when they are opened, not when the page loads.
 *
 * A Site Administrator opens Manage with everything closed: no panel's rows are requested. Then each
 * moved panel is opened and shows its rows — Delete individual versions (lesson plans and
 * presentations), Delete a plan / a presentation, Not linked to a lesson (Clean up documents), Replaced plans and presentations, and a Roles & Access cell's list of people.
 *
 * Seeds the MARK-tagged role fixture into the database the app serves, like `manage.e2e.spec.ts`.
 */
import { readFile } from 'node:fs/promises'

import { sql } from '@payloadcms/db-postgres'
import { expect, test, type Locator } from '@playwright/test'

import { storeDeckSpec } from '../../src/decks/storage'
import type { DeckVersion } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { fetchedDownload } from '../helpers/fetchedDownload'
import {
  MARK,
  createVersionFixture,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { login } from '../helpers/httpWire'
import { importDocuments } from '../helpers/importDocuments'
import { openPanel, openStrands, panelRegion } from '../helpers/manageUi'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const PLAN_SAVE = '1.0.958'
const REPLACED = '1.0.959'
const DECK_TITLE = `${MARK}Panel presentation`
/** A saved presentation version is listed by its own short title, ahead of its presentation's. */
const DECK_VERSION_TITLE = pilotDeckSpec().lesson_title_short
const LOST_DECK = `${MARK}Presentation without a lesson`
const LOST_FILE = `${MARK}Quick check without a lesson`
const MATCHING_FILE = `${MARK}Whole sub-strand copy`
let fx: RoleFixture

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  test.setTimeout(180_000)
  fx = await setupRoleFixture()
  const db = drizzleOf(fx.payload)
  // Lesson plans → Delete individual versions: a teacher's save.
  await createVersionFixture(fx.payload, {
    planId: fx.plan.id,
    subjectGradeId: fx.subjectGrade.id,
    semver: PLAN_SAVE,
    authorId: fx.users.editor.id,
  })
  // Replaced plans and presentations: a version an upload replaced.
  const replaced = await createVersionFixture(fx.payload, {
    planId: fx.plan.id,
    subjectGradeId: fx.subjectGrade.id,
    semver: REPLACED,
  })
  await db.execute(
    sql`UPDATE lesson_bundle_versions SET replaced_at = now() WHERE id = ${replaced.id}`,
  )

  // Presentations → Delete individual versions: an Official presentation and a teacher's save.
  const spec = storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec']
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: '99.1',
      lessonNumber: 1,
      title: DECK_TITLE,
      importFingerprint: `${MARK}panel-presentation`,
    },
    overrideAccess: true,
  })
  const official = await fx.payload.create({
    collection: 'deck-versions',
    data: { deck: deck.id, subjectGrade: fx.subjectGrade.id, semver: '1.0.0', spec },
    overrideAccess: true,
  })
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: official.id },
    overrideAccess: true,
  })
  await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.1.0',
      author: fx.users.editor.id,
      spec,
    },
    overrideAccess: true,
  })

  // Documents without a lesson: a presentation whose lesson is not in the Official version, and a
  // supporting document whose lesson was removed.
  await fx.payload.create({
    collection: 'decks',
    data: {
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: '99.1',
      lessonNumber: 2,
      lessonKey: `ares:${MARK}GONE`,
      title: LOST_DECK,
      importFingerprint: `${MARK}lost-presentation`,
    },
    overrideAccess: true,
  })
  // Keep this identical pair separate from the changed-file pair in the next test.
  const pdf = Buffer.concat([
    await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url)),
    Buffer.from(`\n% ${MARK} Unlinked document fixture\n`),
  ])
  const file = await fx.payload.create({
    collection: 'supporting-files',
    context: { importingSupportingFiles: true },
    overrideAccess: true,
    data: { lessonPlan: fx.plan.id, lessonNumber: 1, title: LOST_FILE, kind: 'quick-check' },
    file: { name: 'lost.pdf', mimetype: 'application/pdf', data: pdf, size: pdf.length },
  })
  await db.execute(
    sql`UPDATE supporting_files SET lesson_number = NULL, lesson_key = ${`ares:${MARK}GONE`} WHERE id = ${file.id}`,
  )
  await fx.payload.create({
    collection: 'supporting-files',
    context: { importingSupportingFiles: true },
    overrideAccess: true,
    data: { lessonPlan: fx.plan.id, title: MATCHING_FILE, kind: 'quick-check' },
    file: { name: 'copy.pdf', mimetype: 'application/pdf', data: pdf, size: pdf.length },
  })
})

test.afterAll(async () => {
  await fx?.teardown()
})

test('a Site Administrator’s closed panels fill when each is opened', async ({ page }) => {
  test.setTimeout(120_000)
  const panelReads: string[] = []
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/manage/') || pathname === '/api/replaced-items') {
      panelReads.push(`${pathname}${new URL(request.url()).search}`)
    }
  })
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/manage`)
  await expect(page.getByRole('heading', { name: 'Lesson plans', exact: true })).toBeVisible()
  expect(panelReads, 'nothing is read for closed panels').toEqual([])

  // Lesson plans.
  await openPanel(page, 'Lesson plans')
  await openPanel(page, 'Delete individual versions')
  const planVersions = await panelRegion(page, 'Delete individual versions')
  await expect(
    planVersions
      .getByRole('listitem')
      .filter({ hasText: `Version ${PLAN_SAVE}` })
      .filter({ hasText: MARK }),
  ).toContainText(fx.users.editor.name)
  expect(panelReads).toEqual(['/api/manage/version-cleanup?series=plans'])
  await openPanel(page, 'Delete a plan (all versions)')
  const planDelete = await panelRegion(page, 'Delete a plan (all versions)')
  await openStrands(planDelete)
  await expect(
    planDelete.getByRole('checkbox', { name: new RegExp(`^Select .*${MARK}`) }),
  ).not.toHaveCount(0)

  // Presentations keeps its version lists. Repairs live in Clean up documents.
  await openPanel(page, 'Presentations')
  const presentations = await panelRegion(page, 'Presentations')
  // This fixture can still appear in Set an Official version. Check for the old repair controls.
  await expect(
    presentations.getByRole('heading', { name: 'Documents without a lesson', includeHidden: true }),
  ).toHaveCount(0)
  await expect(
    presentations.getByRole('button', { name: 'Reattach', includeHidden: true }),
  ).toHaveCount(0)
  const deckVersionsTrigger = presentations.getByRole('button', {
    name: 'Delete individual versions',
  })
  await deckVersionsTrigger.click()
  const deckVersions = page.locator(
    `[id="${await deckVersionsTrigger.getAttribute('aria-controls')}"]`,
  )
  await expect(
    deckVersions
      .getByRole('listitem')
      .filter({ hasText: 'Version 1.1.0' })
      .filter({ hasText: `Lesson 1 · ${DECK_VERSION_TITLE}` })
      .filter({ hasText: fx.users.editor.name }),
  ).toBeVisible()
  await openPanel(page, 'Delete a presentation (all versions)')
  const deckDelete = await panelRegion(page, 'Delete a presentation (all versions)')
  await openStrands(deckDelete)
  await expect(
    deckDelete.getByRole('checkbox', {
      name: new RegExp(`^Select Lesson 1 · ${MARK}Panel presentation`),
    }),
  ).toBeVisible()

  await openPanel(page, 'Clean up documents')
  expect(panelReads.some((path) => path.includes('removed-documents'))).toBe(false)
  await openPanel(page, 'Not linked to a lesson')
  const unlinked = await panelRegion(page, 'Not linked to a lesson')
  await expect(unlinked.getByRole('listitem').filter({ hasText: LOST_FILE })).toContainText(
    'Lesson removed',
  )
  await expect(unlinked.getByRole('listitem').filter({ hasText: LOST_DECK })).toContainText(
    'Lesson no longer matches',
  )
  await openPanel(page, 'Possible duplicates')
  const duplicates = await panelRegion(page, 'Possible duplicates')
  for (const title of [LOST_FILE, MATCHING_FILE]) {
    await expect(duplicates.getByRole('listitem').filter({ hasText: title })).toBeVisible()
  }
  await openPanel(page, 'Find and delete a document')
  await expect(
    (await panelRegion(page, 'Find and delete a document')).getByRole('searchbox'),
  ).toBeVisible()

  // Replaced plans and presentations.
  await openPanel(page, 'Replaced plans and presentations')
  await expect(
    (await panelRegion(page, 'Replaced plans and presentations'))
      .getByRole('row')
      .filter({ hasText: `Version ${REPLACED}` })
      .filter({ hasText: MARK }),
  ).toBeVisible()

  // Roles & Access: the list of people to choose from is built when a cell is opened.
  await openPanel(page, 'Roles & Access')
  const people = page.locator(`#roles-group-${fx.subjectGrade.id} datalist option`)
  await expect(people).toHaveCount(0)
  await page.locator(`#sg-${fx.subjectGrade.id}`).click()
  await expect(people).not.toHaveCount(0)

  expect(panelReads.sort()).toEqual(
    [
      '/api/manage/delete-rows?series=plans',
      '/api/manage/delete-rows?series=presentations',
      '/api/manage/removed-documents?collection=all',
      '/api/manage/document-cleanup?view=duplicates',
      '/api/manage/document-cleanup?view=find',
      '/api/manage/version-cleanup?series=plans',
      '/api/manage/version-cleanup?series=presentations',
      '/api/replaced-items',
    ].sort(),
  )
})

test('Replaced plans and presentations keeps the tools and selection usable at 1280px and 360px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/manage?open=replaced`)
  const panel = await panelRegion(page, 'Replaced plans and presentations')
  await panel.getByRole('searchbox').fill(MARK)
  const table = panel.getByRole('table', { name: 'Lesson plans' })
  const everything = panel.getByRole('button', { name: /^Delete everything/ })
  const password = panel.getByLabel('Enter your current password to delete')
  const row = table.getByRole('row').filter({ hasText: `Version ${REPLACED}` })
  await expect(everything).toBeDisabled()
  await expect(table.locator('thead')).toBeVisible()
  await expect(row.getByRole('link', { name: 'Open' })).toBeVisible()
  await table.getByRole('checkbox', { name: 'Select all: Lesson plans' }).check()
  const selected = panel.getByRole('button', { name: 'Delete selected (1)' })
  await expect(selected).toBeDisabled()
  await password.fill(fx.password)
  await expect(selected).toBeEnabled()
  await expect(selected).toHaveClass(/btn--danger/)
  await expect(everything).toHaveClass(/btn--danger/)

  await page.setViewportSize({ width: 360, height: 800 })
  await expect(table.locator('thead')).toBeHidden()
  await expect(row.getByRole('checkbox')).toBeVisible()
  await expect(row.getByRole('link', { name: 'Open' })).toBeVisible()
  await expect(selected).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
})

test('a Delete panel’s strands open when its rows arrive late', async ({ page }) => {
  // Issue 1169: the rows load when the panel opens (issue 958). A slow read must not leave the
  // strands unopened when the test reads them.
  await page.route('**/api/manage/delete-rows**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/manage`)
  await expect(page.getByRole('heading', { name: 'Lesson plans', exact: true })).toBeVisible()
  await openPanel(page, 'Lesson plans')
  await openPanel(page, 'Delete a plan (all versions)')
  const planDelete = await panelRegion(page, 'Delete a plan (all versions)')
  await openStrands(planDelete)
  await expect(
    planDelete.getByRole('checkbox', { name: new RegExp(`^Select .*${MARK}`) }),
  ).not.toHaveCount(0)
})

test('a Subject Administrator can keep the newest document and restore the old copy', async ({
  page,
}) => {
  test.setTimeout(120_000)
  const prefix = `${MARK}Cleanup`
  const title = `${prefix}_L1_StudentMaterials.pdf`
  const content = minimalBundleContent()
  const version = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      meta: { ...content.meta, filePrefix: prefix },
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.960',
      title: `${MARK}Cleanup plan`,
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: version.id },
  })
  const token = await login(fx.users.siteAdmin.email, fx.password)
  const pdf = await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))
  const save = (bytes: BlobPart[]) =>
    importDocuments(fx.payload, token, [new File(bytes, title, { type: 'application/pdf' })], title)
  const old = await save([new Uint8Array(pdf)])
  const newest = await save([new Uint8Array(pdf), '\n% Updated materials\n'])
  const link = (filename: string | null | undefined) => `/api/supporting-files/file/${filename}`

  await page.setViewportSize({ width: 1280, height: 800 })
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/admin/collections/supporting-files`)
  await expect(page.getByRole('link', { name: /^create new/i })).toHaveCount(0)
  await page.context().clearCookies()
  await loginAs(page, fx, 'subjectAdmin')

  await page.goto(
    `${BASE}/manage?open=other-files.find&at=panel-other-files-find&document=${old.id}`,
  )
  const selected = await panelRegion(page, 'Find and delete a document')
  await expect(selected.getByRole('listitem')).toHaveCount(1)
  const downloadIn = (area: Locator, path: string) =>
    fetchedDownload(page, area.getByRole('button', { name: 'Download' }), path)
  const saved = await downloadIn(selected, link(old.filename))
  expect(saved.filename).toBe(title)
  expect(saved.bytes.equals(pdf)).toBe(true)
  await selected.getByRole('link', { name: 'Show all documents' }).click()
  await expect(selected.getByRole('searchbox')).toBeVisible()

  await page.goto(`${BASE}/manage?open=other-files.duplicates,other-files.find`)
  const duplicates = await panelRegion(page, 'Possible duplicates')
  // The separate identical-file fixture also has a Keep newest button.
  const materialsGroup = duplicates.locator('section').filter({
    has: page.getByRole('listitem').filter({ hasText: title }),
  })
  const copies = materialsGroup.getByRole('listitem')
  await expect(copies).toHaveCount(2)
  await expect(copies.first()).toContainText('Newest')
  await downloadIn(copies.first(), link(newest.filename))

  await page.setViewportSize({ width: 375, height: 812 })
  const find = await panelRegion(page, 'Find and delete a document')
  // On a phone the lists are read-only (issue 1142); the filters come back on a computer.
  await expect(find.getByRole('searchbox')).toHaveCount(0)
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(375)

  await page.setViewportSize({ width: 1280, height: 800 })
  await find.getByRole('searchbox').fill(prefix)
  await find.getByLabel('Kind').selectOption('student-materials')
  await expect(find.getByRole('listitem')).toHaveCount(2)

  const dialog = page.waitForEvent('dialog')
  const keeping = materialsGroup
    .getByRole('button', { name: 'Keep newest, delete the others' })
    .click()
  const confirmation = await dialog
  await confirmation.accept()
  await keeping
  expect(confirmation.message()).toContain('delete 1 file')
  expect(confirmation.message()).toContain('Recently deleted for 30 days')
  await expect(find.getByRole('listitem')).toHaveCount(1)
  await downloadIn(find, link(newest.filename))

  await openPanel(page, 'Recently deleted')
  const recentlyDeleted = await panelRegion(page, 'Recently deleted')
  const held = recentlyDeleted.getByRole('row').filter({ hasText: title })
  await expect(held).toHaveCount(1)
  await held.getByRole('checkbox').check()
  await recentlyDeleted.getByRole('button', { name: 'Restore selected (1)' }).click()
  await expect(held).toHaveCount(0)
  await expect(find.getByRole('listitem')).toHaveCount(2)
  const restored: string[] = []
  for (const row of await find.getByRole('listitem').all()) {
    restored.push((await downloadIn(row, link(''))).path)
  }
  expect(restored.sort()).toEqual([link(old.filename), link(newest.filename)].sort())
})
