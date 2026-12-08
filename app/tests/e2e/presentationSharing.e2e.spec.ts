/**
 * Issue 654 in a real browser: from a lesson's Presentation menu, Message a colleague and Start a forum
 * discussion arrive with the presentation reference shown, and following that reference opens the
 * lesson plan page with that lesson's Presentation menu open. A reference the reader can no longer
 * follow is said on the page.
 *
 * A two-lesson plan (through `ingestItems`, so its lessons are numbered) has an Official presentation
 * for lesson 1, saved by the Teacher with editing access.
 */
import { expect, test, type Page } from '@playwright/test'

import { storeDeckSpec } from '../../src/decks/storage'
import { ingestItems } from '../../src/ingest/index'
import { presentationHref } from '../../src/lib/lessonReference'
import { signInHref } from '../../src/lib/signInReturn'
import type { DeckVersion } from '../../src/payload-types'
import { clearLoginTargetBudget } from '../helpers/db'
import { clearPostingCaps } from '../helpers/discussions'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import {
  MARK,
  minimalBundleContent,
  minimalResourceLinks,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const SUBSTRAND_ID = '98.654'
const SUBSTRAND_NAME = 'Shared presentations'
const LABEL = `${SUBSTRAND_NAME} · Lesson 1 presentation (1.0.2)`

let fx: RoleFixture
let planId: number
let deckId: number
let deckVersionId: number

function rawBundle(): Record<string, unknown> {
  return {
    schemaVersion: '1.0.0',
    META: {
      subject: `${MARK}Biology`,
      grade: 12,
      substrand_id: SUBSTRAND_ID,
      substrand_name: SUBSTRAND_NAME,
      titleDoc: `${MARK}Sharing plan`,
    },
    UNIT: null,
    LESSONS: [1, 2].map((number) => ({
      number,
      title: `${MARK}Lesson title ${number}`,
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

const menuButton = (page: Page) => page.getByRole('button', { name: 'Lesson 1 presentation' })

/** Open lesson 1's Presentation menu on the lesson page and follow `item`. */
async function fromPresentationMenu(page: Page, item: string) {
  await page.goto(`${BASE}/lessons/${planId}`)
  await menuButton(page).click()
  await page.locator('.share-menu').getByRole('link', { name: item }).click()
}

/** Lesson 1's Presentation menu is open on the referenced version, its row opened and in view. */
async function expectPresentationMenuOpen(landing: Page) {
  expect(new URL(landing.url()).pathname).toBe(`/lessons/${planId}`)
  expect(new URL(landing.url()).searchParams.get('presentation')).toBe(String(deckVersionId))
  expect(new URL(landing.url()).hash).toBe('#lesson-1')
  await expect(menuButton(landing)).toHaveAttribute('aria-expanded', 'true')
  await expect(landing.locator('.share-menu')).toContainText(
    'Everything here acts on the Lesson 1 presentation (1.0.2).',
  )
  await expect(landing.locator('details#lesson-1')).toHaveAttribute('open', '')
  await expect(landing.locator('details#lesson-1')).toBeInViewport()
}

/** Sign in as the teacher on the sign-in page `page` is showing. */
async function signInHere(page: Page) {
  await page.locator('input[type="email"]').fill(fx.users.teacher.email)
  await page.locator('input[type="password"]').fill(fx.password)
  await page.locator('button[type="submit"]').click()
}

/** Follow the presentation reference (it opens a new tab) and check where it lands. */
async function followReference(page: Page) {
  const [landing] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByRole('link', { name: `${LABEL}, opens in a new tab` }).click(),
  ])
  await landing.waitForLoadState()
  await expectPresentationMenuOpen(landing)
  await landing.close()
}

test.describe('Presentation menu: message and discuss a presentation', () => {
  test.beforeAll(async () => {
    test.setTimeout(120_000)
    fx = await setupRoleFixture()
    await setForumEnabled(fx.payload, true)
    const [imported] = await ingestItems(fx.payload, [
      { name: 'sharing.json', extract: () => rawBundle() },
    ])
    planId = imported.id
    const deck = await fx.payload.create({
      collection: 'decks',
      data: {
        title: `${MARK}Lesson 1 deck`,
        lessonPlan: planId,
        subjectGrade: fx.subjectGrade.id,
        substrandId: SUBSTRAND_ID,
        lessonNumber: 1,
        importFingerprint: `${MARK}presentation-sharing`,
      },
    })
    deckId = deck.id
    deckVersionId = (
      await fx.payload.create({
        collection: 'deck-versions',
        data: {
          deck: deck.id,
          subjectGrade: fx.subjectGrade.id,
          semver: '1.0.2',
          author: fx.users.editor.id,
          spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
        },
      })
    ).id
    await fx.payload.update({
      collection: 'decks',
      id: deck.id,
      data: { officialVersion: deckVersionId },
    })
  })

  test.afterAll(async () => {
    if (!fx) return
    await clearPostingCaps(fx.payload, Object.values(fx.users))
    await fx.teardown()
  })

  test('Message a colleague arrives with the presentation, and the reference opens its menu', async ({
    browser,
  }) => {
    const sender = await browser.newPage()
    const recipient = await browser.newPage()
    try {
      await loginAs(sender, fx, 'teacher')
      await fromPresentationMenu(sender, 'Message a colleague')
      await sender.waitForURL(new RegExp(`/messages\\?deckVersion=${deckVersionId}$`))
      await expect(sender.locator('.msg-compose__about')).toContainText(`About: ${LABEL}`)
      await sender
        .getByRole('combobox', { name: 'To', exact: true })
        .selectOption(String(fx.users.editor.id))
      await sender
        .getByRole('textbox', { name: 'Message', exact: true })
        .fill(`${MARK}Look at these slides`)
      await sender.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(sender.getByRole('status')).toHaveText('Message sent.')

      await loginAs(recipient, fx, 'editor')
      await recipient.goto(`${BASE}/messages`)
      const received = recipient.locator('.msg', { hasText: `${MARK}Look at these slides` })
      await expect(received.locator('.lesson-reference')).toContainText(`Presentation: ${LABEL}`)
      await followReference(recipient)
    } finally {
      await Promise.all([sender.close(), recipient.close()])
    }
  })

  test('Start a forum discussion arrives with the presentation, and the reference opens its menu', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await fromPresentationMenu(page, 'Start a forum discussion…')
    await page.waitForURL(new RegExp(`/discuss/new\\?deckVersion=${deckVersionId}$`))
    await expect(page.locator('.disc-picker')).toContainText(`Presentation reference: ${LABEL}`)
    await page.getByLabel('Title').fill(`${MARK}About the lesson 1 slides`)
    await page.getByLabel('Post', { exact: true }).fill('Is slide 3 too busy?')
    await page.getByRole('button', { name: 'Post', exact: true }).click()
    await page.waitForURL(/\/discuss\/\d+$/)
    await expect(page.locator('.lesson-reference').first()).toContainText(`Presentation: ${LABEL}`)
    await followReference(page)
  })

  test('signed out, an emailed presentation link opens the presentation after signing in', async ({
    page,
  }) => {
    // Signed in once so the Welcome dialog is dismissed for this page, then signed out.
    await loginAs(page, fx, 'teacher')
    await page.context().clearCookies()
    // The link a too-large email carries (jobs/emailVersionArtifact.ts).
    await page.goto(`${BASE}${signInHref(presentationHref(planId, 1, deckVersionId))}`)
    await signInHere(page)
    await page.waitForURL(new RegExp(`/lessons/${planId}\\?presentation=`))
    await expectPresentationMenuOpen(page)
  })

  test('a first sign-in from an emailed link keeps the menu open under the Welcome tour', async ({
    page,
  }) => {
    // A new browser: nothing pre-dismissed, so the Welcome tour opens over the landing page.
    await clearLoginTargetBudget(fx.payload, fx.users.teacher.email.toLowerCase())
    await page.goto(`${BASE}${signInHref(presentationHref(planId, 1, deckVersionId))}`)
    await signInHere(page)
    await page.waitForURL(new RegExp(`/lessons/${planId}\\?presentation=`))
    const tour = page.getByRole('dialog')
    await expect(tour).toBeVisible()
    await tour.getByRole('button', { name: 'Dismiss' }).click()
    await expect(tour).toBeHidden()
    await expectPresentationMenuOpen(page)
  })

  test('signed out, the lesson page’s Sign in comes back to the presentation', async ({ page }) => {
    await loginAs(page, fx, 'teacher')
    await page.context().clearCookies()
    await page.goto(`${BASE}${presentationHref(planId, 1, deckVersionId)}`)
    await page.getByRole('link', { name: 'Sign in' }).click()
    await page.waitForURL(/\/login\?next=/)
    await signInHere(page)
    await page.waitForURL(new RegExp(`/lessons/${planId}\\?presentation=`))
    await expectPresentationMenuOpen(page)
  })

  test('an emailed link lands on the Official page, its downloads made with the version sent', async ({
    page,
  }) => {
    // The email was made with a retained version of the plan, not the Official one.
    const content = minimalBundleContent()
    const sentWith = await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...content,
        meta: { ...content.meta, substrand_id: SUBSTRAND_ID, substrand_name: SUBSTRAND_NAME },
        lessons: [1, 2].map((number) => ({ ...content.lessons[0]!, number })),
        lessonPlan: planId,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.7',
        title: `${MARK}Sent with`,
      } as never,
    })
    const plan = await fx.payload.findByID({ collection: 'lesson-plans', id: planId, depth: 0 })
    const officialId = plan.officialVersion as number
    const pdfHref = () =>
      page.locator('.share-menu').getByRole('link', { name: 'Download — PDF' }).getAttribute('href')
    const goneNotice = page.getByRole('status').filter({ hasText: 'was sent with' })

    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}${presentationHref(planId, 1, deckVersionId, sentWith.id)}`)
    await expectPresentationMenuOpen(page)
    await expect(page.locator('.lesson-context')).toContainText('Official')
    expect(await pdfHref()).toBe(
      `/api/decks/${deckId}/download?planVersion=${sentWith.id}&deckVersion=${deckVersionId}&as=pdf`,
    )
    await expect(goneNotice).toHaveCount(0)

    // A version sent with that can no longer be used (another lesson plan's, or one since deleted):
    // the version on screen is used, and the page says the download may differ from the file sent.
    for (const gone of [fx.version.id, 2147483647]) {
      await page.goto(`${BASE}${presentationHref(planId, 1, deckVersionId, gone)}`)
      await expectPresentationMenuOpen(page)
      expect(await pdfHref()).toContain(`?planVersion=${officialId}&`)
      await expect(goneNotice).toHaveText(
        'The lesson plan version this presentation was sent with is no longer available. Its ' +
          'downloads here are made with the version shown, so they may differ from the file that was sent.',
      )
    }
  })

  test('a presentation of a lesson the Official version lacks opens from a retained version', async ({
    page,
  }) => {
    // A retained version with a third lesson, and that lesson's presentation.
    const content = minimalBundleContent()
    const retained = await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...content,
        meta: { ...content.meta, substrand_id: SUBSTRAND_ID, substrand_name: SUBSTRAND_NAME },
        lessons: [1, 2, 3].map((number) => ({ ...content.lessons[0]!, number })),
        lessonPlan: planId,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.9',
        title: `${MARK}Three lessons`,
      } as never,
    })
    const deck = await fx.payload.create({
      collection: 'decks',
      data: {
        title: `${MARK}Lesson 3 deck`,
        lessonPlan: planId,
        subjectGrade: fx.subjectGrade.id,
        substrandId: SUBSTRAND_ID,
        lessonNumber: 3,
        importFingerprint: `${MARK}presentation-sharing-3`,
      },
    })
    const version = await fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.4',
        author: fx.users.editor.id,
        spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
      },
    })
    await fx.payload.update({
      collection: 'decks',
      id: deck.id,
      data: { officialVersion: version.id },
    })

    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}${presentationHref(planId, 3, version.id)}`)
    const notice = page.getByRole('status').filter({ hasText: 'presentation' })
    await expect(notice).toContainText(
      'The Lesson 3 presentation you followed is not part of this version of the lesson plan.',
    )
    await notice.getByRole('link', { name: 'Open it in version 1.0.9' }).click()
    await page.waitForURL(new RegExp(`version=${retained.id}`))
    expect(new URL(page.url()).searchParams.get('presentation')).toBe(String(version.id))
    expect(new URL(page.url()).hash).toBe('#lesson-3')
    const button = page.getByRole('button', { name: 'Lesson 3 presentation' })
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('.share-menu')).toContainText(
      'Everything here acts on the Lesson 3 presentation (1.0.4).',
    )
  })

  test('a lesson whose presentation changed with the version opens its menu from a retained version', async ({
    page,
  }) => {
    // A release renumbered the sub-strand: a retained version under its old ID has a Lesson 1 with a
    // presentation of its own, while the Official page's Lesson 1 shows the current one.
    const content = minimalBundleContent()
    const oldSubstrand = `${SUBSTRAND_ID}.old`
    const retained = await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...content,
        meta: { ...content.meta, substrand_id: oldSubstrand, substrand_name: SUBSTRAND_NAME },
        lessons: [1].map((number) => ({ ...content.lessons[0]!, number })),
        lessonPlan: planId,
        subjectGrade: fx.subjectGrade.id,
        semver: '0.9.0',
        title: `${MARK}Old sub-strand`,
      } as never,
    })
    const deck = await fx.payload.create({
      collection: 'decks',
      data: {
        title: `${MARK}Old Lesson 1 deck`,
        lessonPlan: planId,
        subjectGrade: fx.subjectGrade.id,
        substrandId: oldSubstrand,
        lessonNumber: 1,
        importFingerprint: `${MARK}presentation-sharing-old-1`,
      },
    })
    const version = await fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '0.9.1',
        author: fx.users.editor.id,
        spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
      },
    })
    await fx.payload.update({
      collection: 'decks',
      id: deck.id,
      data: { officialVersion: version.id },
    })

    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}${presentationHref(planId, 1, version.id)}`)
    // The Official page's Lesson 1 menu is the current presentation's, and stays closed.
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')
    const notice = page.getByRole('status').filter({ hasText: 'presentation' })
    await notice.getByRole('link', { name: 'Open it in version 0.9.0' }).click()
    await page.waitForURL(new RegExp(`version=${retained.id}`))
    // Only the query changed, and the same Lesson 1 row now opens on the old presentation.
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('.share-menu')).toContainText(
      'Everything here acts on the Lesson 1 presentation (0.9.1).',
    )
  })

  test('a presentation reference the reader cannot follow is said on the page', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${planId}?presentation=2147483647#lesson-1`)
    await expect(page.getByRole('status').filter({ hasText: 'presentation' })).toHaveText(
      'The presentation you followed is no longer available on this lesson plan.',
    )
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')
  })
})
