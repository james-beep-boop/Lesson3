/**
 * Issue 535 end to end: a plan import, a deck upload through the deck import endpoint, a plan re-import
 * that retitles lesson 2 and is made Official, then each lesson's Presentation menu on the lesson
 * page. Only the lesson 2 slides warn that they were made for another lesson title.
 * Issue 702 exercises the same page after a sub-strand renumber with permanent lesson IDs.
 *
 * The plan goes through `ingestItems`, the shared core of the plan upload endpoint and the CLI, so
 * the re-import arrives as 2.0.0 Not Official, as it does in the app. An administrator then makes it
 * Official through the API.
 */
import { expect, test } from '@playwright/test'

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
  const body = new FormData()
  body.set('lessonPlan', String(targetPlan))
  body.set('file', new File([JSON.stringify(content)], `L${lessonNumber}.spec.json`))
  const response = await fetch(`${BASE}/api/decks/upload`, {
    method: 'POST',
    headers: { Authorization: `JWT ${token}` },
    body,
  })
  const text = await response.text()
  expect(response.status, text).toBe(200)
  return (JSON.parse(text) as { decks: { id: number; lessonNumber: number }[] }).decks[0]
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
    const button = page.getByRole('button', { name: `Lesson ${lessonNumber} presentation` })
    await button.click()
    const menu = page.locator(
      `.doc-disclosure-row:has(> details[data-lesson="${lessonNumber}"]) .share-menu`,
    )
    await expect(menu).toBeVisible()
    const notice = menu.getByText('This presentation was made for')
    if (lessonNumber === 2) {
      await expect(notice).toHaveText(
        `This presentation was made for “${lessonTitle('Two')}”. The lesson plan has changed since.`,
      )
    } else {
      await expect(notice).toHaveCount(0)
    }
    await button.click()
    await expect(menu).toHaveCount(0)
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
  await expect(page.getByRole('button', { name: /^Lesson \d+ presentation$/ })).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Lesson 2 presentation' })).toHaveCount(0)

  for (const { deck, lessonNumber } of presentations) {
    const button = page.getByRole('button', { name: `Lesson ${lessonNumber} presentation` })
    await button.click()
    const menu = page.locator(
      `.doc-disclosure-row:has(> details[data-lesson="${lessonNumber}"]) .share-menu`,
    )
    const download = `/api/decks/${deck.id}/download?planVersion=${planVersion}&deckVersion=${deck.officialVersion}`
    await expectPresentationDownloadRequest(
      page,
      menu.getByRole('button', { name: 'Download this presentation as PPTX' }),
      `${download}&as=pptx`,
    )
    await expectPresentationDownloadRequest(
      page,
      menu.getByRole('button', { name: 'Download this presentation as PDF' }),
      `${download}&as=pdf`,
    )
    await button.click()
  }

  await page.getByRole('button', { name: /^Share/ }).click()
  await expect(
    page.getByRole('button', { name: 'Download all presentations as PPTX' }),
  ).toBeVisible()
})
