/**
 * Issue 958: Manage's heavy panels fill when they are opened, not when the page loads.
 *
 * A Site Administrator opens Manage with everything closed: no panel's rows are requested. Then each
 * moved panel is opened and shows its rows — Delete individual versions (lesson plans and
 * presentations), Delete a plan / a presentation, Documents without a lesson (Presentations and
 * Supporting documents), Replaced plans and presentations, and a Roles & Access group's pickers.
 *
 * Seeds the MARK-tagged role fixture into the database the app serves, like `manage.e2e.spec.ts`.
 */
import { readFile } from 'node:fs/promises'

import { sql } from '@payloadcms/db-postgres'
import { expect, test } from '@playwright/test'

import { storeDeckSpec } from '../../src/decks/storage'
import type { DeckVersion } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, createVersionFixture, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { openPanel, panelRegion } from '../helpers/manageUi'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const PLAN_SAVE = '1.0.958'
const REPLACED = '1.0.959'
const DECK_TITLE = `${MARK}Panel presentation`
/** A saved presentation version is listed by its own short title, ahead of its presentation's. */
const DECK_VERSION_TITLE = pilotDeckSpec().lesson_title_short
const LOST_DECK = `${MARK}Presentation without a lesson`
const LOST_FILE = `${MARK}Quick check without a lesson`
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
  const pdf = await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))
  const file = await fx.payload.create({
    collection: 'supporting-files',
    user: fx.users.subjectAdmin,
    overrideAccess: false,
    data: { lessonPlan: fx.plan.id, lessonNumber: 1, title: LOST_FILE, kind: 'quick-check' },
    file: { name: 'lost.pdf', mimetype: 'application/pdf', data: pdf, size: pdf.length },
  })
  await db.execute(
    sql`UPDATE supporting_files SET lesson_number = NULL, lesson_key = ${`ares:${MARK}GONE`} WHERE id = ${file.id}`,
  )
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
  await page.goto(`${BASE}/admin`)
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
  await expect(
    (await panelRegion(page, 'Delete a plan (all versions)')).getByRole('checkbox', {
      name: new RegExp(`^Select .*${MARK}`),
    }),
  ).not.toHaveCount(0)

  // Presentations: its documents without a lesson, then its own panels.
  await openPanel(page, 'Presentations')
  const presentations = await panelRegion(page, 'Presentations')
  await expect(
    presentations.getByRole('heading', { name: 'Documents without a lesson' }),
  ).toBeVisible()
  await expect(presentations.getByRole('listitem').filter({ hasText: LOST_DECK })).toContainText(
    'Lesson no longer matches',
  )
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
  await expect(
    (await panelRegion(page, 'Delete a presentation (all versions)')).getByRole('checkbox', {
      name: new RegExp(`^Select Lesson 1 · ${MARK}Panel presentation`),
    }),
  ).toBeVisible()

  // Supporting documents.
  await openPanel(page, 'Supporting documents')
  await expect(
    (await panelRegion(page, 'Supporting documents'))
      .getByRole('listitem')
      .filter({ hasText: LOST_FILE }),
  ).toContainText('Lesson removed')

  // Replaced plans and presentations.
  await openPanel(page, 'Replaced plans and presentations')
  await expect(
    (await panelRegion(page, 'Replaced plans and presentations'))
      .getByRole('listitem')
      .filter({ hasText: `Version ${REPLACED}` })
      .filter({ hasText: MARK }),
  ).toBeVisible()

  // Roles & Access: a group's pickers appear when the group is opened.
  await openPanel(page, 'Users')
  await openPanel(page, 'Roles & Access')
  const pickers = page.locator(`#roles-group-${fx.subjectGrade.id} select`)
  await expect(pickers).toHaveCount(0)
  await page.locator(`#sg-${fx.subjectGrade.id}`).click()
  await expect(pickers.first()).toBeVisible()

  expect(panelReads.sort()).toEqual(
    [
      '/api/manage/delete-rows?series=plans',
      '/api/manage/delete-rows?series=presentations',
      '/api/manage/removed-documents?collection=decks',
      '/api/manage/removed-documents?collection=supporting-files',
      '/api/manage/version-cleanup?series=plans',
      '/api/manage/version-cleanup?series=presentations',
      '/api/replaced-items',
    ].sort(),
  )
})
