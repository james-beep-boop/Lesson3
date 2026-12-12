/**
 * Issue 653 end to end: the lesson plan page's Share menu offers "Download all presentations" as
 * PDF and PowerPoint ZIPs only when the plan has a presentation, and the PowerPoint ZIP downloads.
 * Issue 777 uses the same presentation to download PDF, PowerPoint and teacher aids individually.
 */
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import JSZip from 'jszip'

import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { rawToBundle } from '../../src/ingest/toBundle'
import { clearLoginTargetBudget } from '../helpers/db'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { deckUploadZip, pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const PDF_ROW = 'Download all presentations — PDF (.zip)'
const PPTX_ROW = 'Download all presentations — PowerPoint (.zip)'

let fx: RoleFixture
let planId: number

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
  const body = new FormData()
  body.set('lessonPlan', String(plan.id))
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
  body.set('file', new File([await zip.generateAsync({ type: 'arraybuffer' })], archive.name))
  const upload = await fetch(`${BASE}/api/decks/upload`, {
    method: 'POST',
    headers: { Authorization: `JWT ${token}` },
    body,
  })
  const uploadText = await upload.text()
  expect(upload.status, uploadText).toBe(200)
})

test.afterAll(async () => {
  await fx?.teardown()
})

test('the all-presentations rows appear only with presentations, and the ZIP downloads', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await loginAs(page, fx, 'teacher')

  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  await page.getByRole('button', { name: /Share/ }).click()
  await expect(page.getByRole('button', { name: 'Download all — PDF (.zip)' })).toBeVisible()
  await expect(page.getByRole('button', { name: PDF_ROW })).toHaveCount(0)
  await expect(page.getByRole('button', { name: PPTX_ROW })).toHaveCount(0)

  await page.goto(`${BASE}/lessons/${planId}`)
  await page.getByRole('button', { name: /Share/ }).click()
  await expect(page.getByRole('button', { name: PDF_ROW })).toBeVisible()
  await expect(page.getByRole('button', { name: PPTX_ROW })).toBeVisible()

  const downloading = page.waitForEvent('download', { timeout: 90_000 })
  await page.getByRole('button', { name: PPTX_ROW }).click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe('Biology_Cell_Structure_Slides_pptx.zip')
  const zip = await JSZip.loadAsync(await readFile(await download.path()))
  expect(Object.keys(zip.files)).toEqual(['Biology_Cell_Structure_L1_Slides.pptx'])
})

// Run against an app with SERVER_URL set to E2E_BASE_URL to exercise strict CSRF.
test('a signed-in teacher downloads slides and teacher aids from the Presentation menu', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/lessons/${planId}`)
  await page.getByRole('button', { name: 'Lesson 1 presentation' }).click()
  const menu = page.locator('.presentation-menu .share-menu')

  for (const [label, suffix, signature] of [
    ['Download — PDF', '_Slides.pdf', '%PDF'],
    ['Download — PowerPoint', '_Slides.pptx', 'PK'],
    ['Download teacher aids (.zip)', '_TeacherAids.zip', 'PK'],
  ]) {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 150_000 }),
      menu.getByRole('button', { name: label }).click(),
    ])
    expect(download.suggestedFilename()).toBe(`Biology_Cell_Structure_L1${suffix}`)
    const bytes = await readFile(await download.path())
    expect(bytes.subarray(0, signature.length).toString('ascii')).toBe(signature)
  }
})
