/**
 * A plan import, a presentation upload through Upload ARES files, and a plan re-import that
 * retitles lesson 2. Only the presentation for that lesson warns about the changed title.
 * Issue 702 exercises the same page after a sub-strand renumber with permanent lesson IDs.
 *
 * The fixture uses the atomic plan importer, which saves the revision as Not Official.
 * An administrator then makes it Official through the API.
 */
import { expect, test } from '@playwright/test'

import {
  aresUploadRequest,
  fixtureDeck,
  importDeckFixture,
  uploadJson,
} from '../helpers/aresUpload'
import { ingestItems } from '../../src/ingest/index'
import { clearLoginTargetBudget } from '../helpers/db'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, minimalResourceLinks, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { expectPresentationDownloadRequest } from '../helpers/presentationDownload'

const spec = pilotDeckSpec()

let fx: RoleFixture
let planId: number

const lessonTitle = (text: string) => `${MARK}${text}`

/** A contract-valid raw ARES bundle for the fixture's subject-grade (the reingest suite's shape). */
function rawBundle(titles: string[]) {
  return {
    schemaVersion: '1.0.0',
    META: {
      subject: `${MARK}Biology`,
      grade: 12,
      substrand_id: '98.7',
      substrand_name: `${MARK}98.7 name`,
      titleDoc: `${MARK}Slides warning plan`,
    },
    UNIT: null,
    LESSONS: titles.map((title, index) => ({
      number: index + 1,
      title: lessonTitle(title),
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

const importPlan = (name: string, titles: string[]) =>
  ingestItems(fx.payload, [{ name, extract: () => rawBundle(titles) }])

/** An API token for the fixture's Subject-grade Administrator. */
async function adminToken(): Promise<string> {
  const { email } = fx.users.subjectAdmin
  await clearLoginTargetBudget(fx.payload, email)
  const response = await fetch(`${BASE}/api/users/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: fx.password }),
  })
  const text = await response.text()
  expect(response.status, text).toBe(200)
  return (JSON.parse(text) as { token: string }).token
}

async function uploadPresentation(
  token: string,
  targetPlan: number,
  lessonNumber: number,
  content: Record<string, unknown> = spec,
) {
  const report = await importDeckFixture(
    aresUploadRequest(BASE, { Authorization: `JWT ${token}` }),
    [uploadJson(`L${lessonNumber}.spec.json`, content)],
    targetPlan,
  )
  expect(report.imported).toHaveLength(1)
  return fixtureDeck(fx.payload, targetPlan, lessonNumber)
}

async function makeOfficial(token: string, targetPlan: number, semver: string) {
  const { docs } = await fx.payload.find({
    collection: 'lesson-bundle-versions',
    where: { lessonPlan: { equals: targetPlan }, semver: { equals: semver } },
    depth: 0,
    limit: 1,
    overrideAccess: true,
  })
  const promoted = await fetch(`${BASE}/api/lesson-bundle-versions/${docs[0].id}/make-official`, {
    method: 'POST',
    headers: { Authorization: `JWT ${token}` },
  })
  const promotedText = await promoted.text()
  expect(promoted.status, promotedText).toBe(200)
  return docs[0].id
}

test.beforeAll(async () => {
  test.setTimeout(120_000)
  fx = await setupRoleFixture()
  const [imported] = await importPlan('v1.json', ['One', 'Two', 'Three'])
  planId = imported.id
  const token = await adminToken()

  for (const lessonNumber of [1, 2, 3]) await uploadPresentation(token, planId, lessonNumber)

  const [reimported] = await importPlan('v2.json', ['One', 'Two, reworded', 'Three'])
  expect(reimported.id).toBe(planId)
  await makeOfficial(token, planId, reimported.semver)
})

test.afterAll(async () => {
  await fx?.teardown()
})

test('only the slides for the retitled lesson warn that the plan has changed', async ({ page }) => {
  test.setTimeout(90_000)
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/lessons/${planId}`)

  for (const lessonNumber of [1, 2, 3]) {
    const summary = page.locator(`#lesson-${lessonNumber} > summary`)
    await summary.click()
    const box = page.locator(`#lesson-${lessonNumber}-presentation`)
    await expect(box).toBeVisible()
    const notice = box.getByText('This presentation was made for')
    if (lessonNumber === 2) {
      await expect(notice).toHaveText(
        `This presentation was made for “${lessonTitle('Two')}”. The lesson plan has changed since.`,
      )
    } else {
      await expect(notice).toHaveCount(0)
    }
    await summary.click()
    await expect(box).toBeHidden()
  }
})

test('the lesson page keeps presentations and their downloads after a sub-strand renumber', async ({
  page,
}) => {
  test.setTimeout(90_000)
  const unitId = 'ARES-U-DK702E2E'
  const raw = rawBundle(['Acid properties', 'Bases', 'Indicators'])
  const original = {
    ...raw,
    schemaVersion: '1.2.0',
    META: { ...raw.META, unitId, substrand_id: '3.1', substrand_name: 'Acids and Bases' },
    LESSONS: raw.LESSONS.map((lesson) => ({
      ...lesson,
      lessonId: `ARES-L-DK702E2${lesson.number}`,
    })),
  }
  const [imported] = await ingestItems(fx.payload, [
    { name: 'acids.json', extract: () => original },
  ])
  const token = await adminToken()
  const presentations = []
  for (const [before, after] of [
    [1, 1],
    [2, 3],
  ] as const) {
    const { lessonId } = original.LESSONS[before - 1]
    const { id, lessonNumber } = await uploadPresentation(token, imported.id, before, {
      ...spec,
      unitId,
      lessonId,
    })
    expect(lessonNumber).toBe(before)
    const deck = await fx.payload.findByID({ collection: 'decks', id, depth: 0 })
    expect(deck).toMatchObject({ substrandId: '3.1', lessonKey: `ares:${lessonId}` })
    presentations.push({ deck, lessonNumber: after })
  }

  const renumbered = {
    ...original,
    META: { ...original.META, substrand_id: '2.1' },
    LESSONS: [0, 2, 1].map((index, i) => ({ ...original.LESSONS[index], number: i + 1 })),
  }
  const [reimported] = await ingestItems(fx.payload, [
    { name: 'acids-renumbered.json', extract: () => renumbered },
  ])
  expect(reimported.id).toBe(imported.id)
  const planVersion = await makeOfficial(token, imported.id, reimported.semver)

  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/lessons/${imported.id}`)
  await expect(page.locator('.lesson-presentation-marker')).toHaveCount(2)
  await expect(page.locator('#lesson-2 .lesson-presentation-marker')).toHaveCount(0)

  for (const { deck, lessonNumber } of presentations) {
    const summary = page.locator(`#lesson-${lessonNumber} > summary`)
    await summary.click()
    const box = page.locator(`#lesson-${lessonNumber}-presentation`)
    const download = `/api/decks/${deck.id}/download?planVersion=${planVersion}&deckVersion=${deck.officialVersion}`
    await expectPresentationDownloadRequest(
      page,
      box.getByRole('button', { name: 'Download this presentation as PowerPoint' }),
      `${download}&as=pptx`,
    )
    await expectPresentationDownloadRequest(
      page,
      box.getByRole('button', { name: 'Download this presentation as PDF' }),
      `${download}&as=pdf`,
    )
    await summary.click()
  }

  await page.getByRole('button', { name: 'All presentations ▾' }).click()
  await expect(
    page.getByRole('button', { name: /Download all presentations as (PowerPoint|PPTX)/ }),
  ).toHaveCount(0)
})
