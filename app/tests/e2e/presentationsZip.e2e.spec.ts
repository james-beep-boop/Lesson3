/**
 * Issue 653 end to end: the lesson plan page's Share menu offers all presentations as a PDF ZIP.
 * Issue 777 uses the same presentation to download PDF, PowerPoint and teacher aids individually.
 */
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { aresUploadRequest, importDeckFixture } from '../helpers/aresUpload'
import JSZip from 'jszip'

import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { storeDeckSpec } from '../../src/decks/storage'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { DeckVersion } from '../../src/payload-types'
import { clearLoginTargetBudget } from '../helpers/db'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { fetchedDownload } from '../helpers/fetchedDownload'
import {
  MARK,
  setAdvancedTools,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { deckUploadZip, pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const PDF_ROW = 'Download all presentations as PDF'
// Same disposable database, with SMTP configured (as in offlineSignup.e2e.spec.ts).
const smtpBase =
  process.env.E2E_SMTP_BASE_URL ??
  (new URL(BASE).hostname === 'lesson3-e2e' ? 'http://pdf-private:3000' : BASE)

let fx: RoleFixture
let planId: number
let planVersionId: number

test.beforeAll(async () => {
  test.setTimeout(120_000)
  fx = await setupRoleFixture()
  // With ARES IDs: the builder refuses lesson data without them (issue 712).
  const bundle = rawToBundle(withAresIds(pilotBundle)) as { meta: Record<string, unknown> }
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Presentations ZIP`, subjectGrade: fx.subjectGrade.id },
  })
  planId = plan.id
  const version = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...bundle,
      meta: { ...bundle.meta, substrand_id: '98.22' },
      title: `${MARK}Presentations ZIP v1.0.0`,
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
    } as never,
  })
  planVersionId = version.id
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: version.id },
  })

  const { email } = fx.users.subjectAdmin
  await clearLoginTargetBudget(fx.payload, email)
  const login = await fetch(`${BASE}/api/users/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: fx.password }),
  })
  const loginText = await login.text()
  expect(login.status, loginText).toBe(200)
  const { token } = JSON.parse(loginText) as { token: string }
  // With a picture for every illustration: the app's renderer refuses missing art.
  const spec = pilotDeckSpec()
  const archive = await deckUploadZip({ 1: spec })
  const zip = await JSZip.loadAsync(await archive.arrayBuffer())
  zip.file(
    'L1.aids.json',
    JSON.stringify({
      aids: [
        {
          kind: 'reference_sheet',
          title: 'Cell structures',
          slide: spec.slides[0]!.title,
          intro: 'Compare these cell structures.',
          sections: [{ text: 'Name a part of the cell.' }],
        },
      ],
    }),
  )
  const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], archive.name)
  const report = await importDeckFixture(
    aresUploadRequest(BASE, { Authorization: `JWT ${token}` }),
    [file],
    plan.id,
  )
  const presentation = report.rows.find(({ kind }) => kind === 'lesson-deck')
  expect(report.imported).toContain(presentation?.id)
})

/** Presentation downloads counted in Usage for this fixture's lessons. */
async function presentationDownloads() {
  const { docs } = await fx.payload.find({
    collection: 'usage-counts',
    where: {
      action: { equals: 'download-presentation' },
      subjectGrade: { equals: fx.subjectGrade.id },
      lessonKey: { exists: true },
    },
    pagination: false,
  })
  return docs.reduce((total, { count }) => total + count, 0)
}

test.afterAll(async () => {
  await fx?.teardown()
})

test('the all-presentations rows appear only with presentations, and the ZIP downloads', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await loginAs(page, fx, 'teacher')

  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  await page.getByRole('button', { name: 'More ▾' }).click()
  await expect(page.getByRole('button', { name: 'Download all documents as PDF' })).toBeVisible()
  await expect(page.getByRole('button', { name: PDF_ROW })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'All presentations ▾' })).toHaveCount(0)

  await page.goto(`${BASE}/lessons/${planId}`)
  await page.getByRole('button', { name: 'All presentations ▾' }).click()
  await expect(page.getByRole('button', { name: PDF_ROW })).toBeVisible()
  await expect(page.getByRole('button', { name: PDF_ROW })).toBeVisible()

  const lessonUrl = page.url()
  const counted = await presentationDownloads()
  const { filename, bytes } = await fetchedDownload(
    page,
    page.getByRole('button', { name: PDF_ROW }),
    `/api/lesson-plan-presentations/${planVersionId}?as=pdf`,
    'POST',
  )
  expect(filename).toBe('Biology_Cell_Structure_Slides_pdf.zip')
  const zip = await JSZip.loadAsync(bytes)
  expect(Object.keys(zip.files)).toEqual(['Biology_Cell_Structure_L1_Slides.pdf'])
  // One presentation download for the one lesson in the ZIP, counted once the page reports the ZIP arrived.
  await expect.poll(presentationDownloads).toBe(counted + 1)
  await expect(page).toHaveURL(lessonUrl)
  await page.getByRole('button', { name: 'All presentations ▾' }).click()
  await expect(page.getByRole('button', { name: PDF_ROW })).toBeEnabled()
})

// Run against an app with SERVER_URL set to E2E_BASE_URL to exercise strict CSRF.
test('a signed-in teacher downloads slides and teacher aids from inside the lesson', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/lessons/${planId}`)
  await page.locator('#lesson-1 > summary').click()
  const box = page.locator('#lesson-1-presentation')

  for (const [label, suffix, signature] of [
    ['Download this presentation as PDF', '_Slides.pdf', '%PDF'],
    ['Download this presentation as PowerPoint', '_Slides.pptx', 'PK'],
    ['Download teacher aids (.zip)', '_TeacherAids.zip', 'PK'],
  ]) {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 150_000 }),
      box.getByRole('button', { name: label }).click(),
    ])
    expect(download.suggestedFilename()).toBe(`Biology_Cell_Structure_L1${suffix}`)
    const bytes = await readFile(await download.path())
    expect(bytes.subarray(0, signature.length).toString('ascii')).toBe(signature)
  }
})

test('a working presentation link opens and downloads the Official presentation', async ({
  page,
}) => {
  test.setTimeout(180_000)
  const {
    docs: [deck],
  } = await fx.payload.find({
    collection: 'decks',
    where: { lessonPlan: { equals: planId } },
    depth: 0,
  })
  const working = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.1',
      spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
    },
  })
  await loginAs(page, fx, 'teacher')
  // A query without a fragment also opens the lesson and clears the sticky toolbar.
  await page.setViewportSize({ width: 360, height: 680 })
  await page.goto(`${BASE}/lessons/${planId}?presentation=${working.id}`)
  await expect(page.getByRole('note')).toHaveText(
    'The link you followed was to a working copy of this lesson plan. This is the current version, the one to teach from.',
  )
  await expect(page.locator('#lesson-1')).toHaveAttribute('open', '')
  const box = page.locator('#lesson-1-presentation')
  await expect(box).toBeInViewport()
  await expect
    .poll(async () => {
      const [toolbar, presentation] = await Promise.all([
        page.locator('.lesson-toolbar').boundingBox(),
        box.boundingBox(),
      ])
      return presentation && toolbar ? presentation.y - (toolbar.y + toolbar.height) : -1
    })
    .toBeGreaterThanOrEqual(0)
  const [download, request] = await Promise.all([
    page.waitForEvent('download', { timeout: 150_000 }),
    page.waitForRequest((req) => new URL(req.url()).pathname === `/api/decks/${deck.id}/download`),
    box.getByRole('button', { name: 'Download this presentation as PDF' }).click(),
  ])
  expect(new URL(request.url()).searchParams.get('deckVersion')).toBe(String(deck.officialVersion))
  expect((await readFile(await download.path())).subarray(0, 5).toString('ascii')).toBe('%PDF-')
})

test('both menus group formats at 1280px and keep the email formats at 390px', async ({ page }) => {
  const { features } = await fx.payload.findGlobal({ slug: 'system-settings' })
  // Compare shows only for a deck with two or more readable versions. Add a second one here, not
  // in the test above, so this test passes when it runs alone (a CI retry runs only this one).
  const {
    docs: [deck],
  } = await fx.payload.find({
    collection: 'decks',
    where: { lessonPlan: { equals: planId } },
    depth: 0,
  })
  await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.2',
      spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
    },
  })
  await setForumEnabled(fx.payload, true)
  await setAdvancedTools(fx.payload, true)
  try {
    await loginAs(page, fx, 'editor', { serverURL: smtpBase })
    await page.goto(`${smtpBase}/lessons/${planId}`)
    const share = page.locator('.export-bar .share-menu')
    const presentation = page.locator('.presentation-menu .share-menu')
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 })
      await page.getByRole('button', { name: 'Share ▾', exact: true }).click()
      const downloads = share.getByRole('group', { name: 'Download' })
      const email = share.getByRole('group', { name: 'Email' })
      const rows = downloads.locator('.share-menu__row')
      await expect(rows.locator('> :first-child')).toHaveText([
        'All documents',
        'All presentations',
        'Final explanation',
        'Teacher Key',
        'Summary table',
        'Compact Teacher Guide',
        'Student Summary Table',
      ])
      for (const [index, row] of (await rows.all()).entries()) {
        const formats = index === 1 ? ['PDF'] : width === 1280 ? ['PDF', 'Word'] : ['PDF']
        await expect(row.getByRole('button')).toHaveText(formats)
      }
      const emailRows = email.locator('.share-menu__row')
      await expect(emailRows.locator('> :first-child')).toHaveText([
        'All documents',
        'All presentations',
      ])
      await expect(emailRows.nth(0).getByRole('button')).toHaveText(['PDF', 'Word'])
      await expect(emailRows.nth(1).getByRole('button')).toHaveText(['PDF'])
      await expect(share).not.toContainText('Download as JSON')
      await expect(share.locator('.share-menu__group-label')).toHaveText([
        'DOWNLOAD',
        'EMAIL',
        'DISCUSS',
      ])
      await expect(share.getByRole('group', { name: 'Discuss' }).getByRole('link')).toHaveText([
        'Message a colleague',
        'Start a forum discussion…',
      ])
      const shareBox = (await share.boundingBox())!
      expect(shareBox.x).toBeGreaterThanOrEqual(0)
      expect(shareBox.x + shareBox.width).toBeLessThanOrEqual(width)
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: 'Lesson 1 presentation' }).click()
      await expect(presentation.locator('.share-menu__heading + .share-menu__group')).toHaveText(
        'Edit presentation',
      )
      await expect(presentation.locator('.share-menu__group-label')).toHaveText([
        'DOWNLOAD',
        'EMAIL',
        'DISCUSS',
      ])
      const presentationDownloads = presentation.getByRole('group', { name: 'Download' })
      await expect(presentationDownloads.locator('.share-menu__row > :first-child')).toHaveText([
        'Presentation',
        'Teacher aids',
      ])
      await expect(
        presentationDownloads.locator('.share-menu__row').getByRole('button'),
      ).toHaveText(['PDF', 'PPTX', '.zip'])
      await expect(presentation.getByRole('button', { name: 'Add to favourites' })).toBeVisible()
      await expect(
        presentation.getByRole('group', { name: 'Email' }).getByRole('button'),
      ).toHaveText(['PDF', 'PPTX'])
      await expect(
        presentation.getByRole('group', { name: 'Discuss' }).getByRole('link'),
      ).toHaveText(['Message a colleague', 'Start a forum discussion…'])
      const presentationBox = (await presentation.boundingBox())!
      expect(presentationBox.x).toBeGreaterThanOrEqual(0)
      expect(presentationBox.x + presentationBox.width).toBeLessThanOrEqual(width)
      await page.keyboard.press('Escape')
    }

    await setAdvancedTools(fx.payload, false)
    await page.reload()
    for (const [trigger, menu] of [
      ['Share ▾', share],
      ['Lesson 1 presentation', presentation],
    ] as const) {
      await page.getByRole('button', { name: trigger, exact: true }).click()
      await expect(menu.locator('.share-menu__group-label')).toHaveText(['DOWNLOAD', 'DISCUSS'])
      // The presentation menu adds three unlabelled groups: Compare (the deck has two versions, see
      // above), Version history (issue 1424), and the favorite group between Download and Discuss.
      // With Edit presentation, that makes 6 groups.
      await expect(menu.locator('.share-menu__group')).toHaveCount(trigger === 'Share ▾' ? 2 : 6)
      await expect(menu.getByRole('group', { name: 'Discuss' })).toHaveCSS(
        'border-top-width',
        '1px',
      )
      await page.keyboard.press('Escape')
    }
  } finally {
    await setAdvancedTools(fx.payload, features?.advancedTools === true)
    await setForumEnabled(fx.payload, features?.forumEnabled !== false)
  }
})
