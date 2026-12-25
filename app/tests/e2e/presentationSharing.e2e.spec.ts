/**
 * Issue 654 in a real browser: from a lesson's Presentation menu, Message a colleague and Start a forum
 * discussion arrive with the presentation reference shown. Following it opens the lesson and
 * shows the presentation controls for the caller's access. An unavailable reference shows a notice.
 *
 * A two-lesson plan (through `ingestItems`, so its lessons are numbered) has an Official presentation
 * for lesson 1, saved by the Teacher with editing access.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'

import { storeDeckSpec } from '../../src/decks/storage'
import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { ingestItems } from '../../src/ingest/index'
import { rawToBundle } from '../../src/ingest/toBundle'
import { presentationHref } from '../../src/lib/lessonReference'
import { signInHref } from '../../src/lib/signInReturn'
import type { DeckVersion } from '../../src/payload-types'
import { aresUploadRequest, fixtureDeck, importDeckFixture } from '../helpers/aresUpload'
import { clearLoginTargetBudget } from '../helpers/db'
import { clearPostingCaps, createTopicAs } from '../helpers/discussions'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import {
  MARK,
  minimalBundleContent,
  minimalResourceLinks,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { deckUploadZip, pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'
import { expectPresentationDownloadRequest } from '../helpers/presentationDownload'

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

function expectPresentationLocation(landing: Page) {
  expect(new URL(landing.url()).pathname).toBe(`/lessons/${planId}`)
  expect(new URL(landing.url()).searchParams.get('presentation')).toBe(String(deckVersionId))
  expect(new URL(landing.url()).hash).toBe('#lesson-1')
}

/** Lesson 1's Presentation menu is open on the referenced version, its row opened and in view. */
async function expectPresentationMenuOpen(landing: Page) {
  expectPresentationLocation(landing)
  await expect(menuButton(landing)).toHaveAttribute('aria-expanded', 'true')
  await expect(landing.locator('.share-menu .share-menu__heading-meta span')).toHaveText([
    'Lesson 1',
    'v1.0.2',
  ])
  await expect(landing.locator('details#lesson-1')).toHaveAttribute('open', '')
  await expect(landing.locator('details#lesson-1')).toBeInViewport()
}

async function expectPresentationBoxOpen(landing: Page) {
  expectPresentationLocation(landing)
  await expect(landing.locator('details#lesson-1')).toHaveAttribute('open', '')
  const box = landing.locator('#lesson-1-presentation')
  await expect(box).toBeInViewport()
  await expect(box.getByRole('link', { name: 'Message a colleague about it' })).toHaveAttribute(
    'href',
    `/messages?deckVersion=${deckVersionId}`,
  )
}

/**
 * A short window, so that the lesson row a link names scrolls the notice above it out of view unless
 * the page lands on the notice (issue 654 review R8).
 */
const SHORT_WINDOW = { width: 1000, height: 420 }

/** `notice` is on screen, below the sticky toolbar, once the arrival scroll has settled. */
async function expectNoticeInView(page: Page, notice: Locator) {
  await expect
    .poll(async () => {
      const toolbar = await page.locator('.lesson-toolbar').boundingBox()
      const box = await notice.boundingBox()
      if (!toolbar || !box) return false
      return box.y >= toolbar.y + toolbar.height - 1 && box.y + box.height <= SHORT_WINDOW.height
    })
    .toBe(true)
}

/** Sign in as the teacher on the sign-in page `page` is showing. */
async function signInHere(page: Page) {
  await page.locator('input[type="email"]').fill(fx.users.teacher.email)
  await page.locator('input[type="password"]').fill(fx.password)
  await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
}

/** Follow the presentation reference (it opens a new tab) and check where it lands. */
async function followReference(page: Page, name = LABEL) {
  const [landing] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByRole('link', { name: `${name}, opens in a new tab` }).click(),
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
      await sender.goto(`${BASE}/lessons/${planId}`)
      await sender.locator('#lesson-1 > summary').click()
      await sender.getByRole('link', { name: 'Message a colleague about it' }).click()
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
    await loginAs(page, fx, 'editor')
    await fromPresentationMenu(page, 'Start a forum discussion…')
    await page.waitForURL(new RegExp(`/discuss/new\\?deckVersion=${deckVersionId}$`))
    await expect(page.locator('.disc-picker')).toContainText(`Presentation reference: ${LABEL}`)
    await page.getByLabel('Title').fill(`${MARK}About the lesson 1 slides`)
    await page.getByLabel('Post', { exact: true }).fill('Is slide 3 too busy?')
    await page.getByRole('button', { name: 'Post', exact: true }).click()
    await page.waitForURL(/\/discuss\/\d+$/)
    const frame = page.getByRole('group', {
      name: `About ${MARK}Biology · Grade 12 · ${SUBSTRAND_NAME} · Lesson 1`,
    })
    await expect(frame).toContainText('Presentation · Version 1.0.2')
    await expect(frame.getByRole('link'), 'nothing to compare').toHaveCount(1)
    await followReference(page, 'Open presentation')
  })

  test('a forum post naming slide 3 opens that slide for a Teacher', async ({ page }) => {
    test.setTimeout(180_000)
    // Use the pilot with ARES IDs and pictures so the PDF preview can build the real slides.
    const plan = await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Slide links plan`, subjectGrade: fx.subjectGrade.id },
    })
    const planVersion = await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(withAresIds(pilotBundle)),
        title: `${MARK}Slide links plan v1.0.0`,
        lessonPlan: plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.0',
      } as never,
    })
    await fx.payload.update({
      collection: 'lesson-plans',
      id: plan.id,
      data: { officialVersion: planVersion.id },
    })
    await loginAs(page, fx, 'subjectAdmin')
    const cookies = await page.context().cookies(BASE)
    await importDeckFixture(
      aresUploadRequest(BASE, {
        Origin: new URL(BASE).origin,
        Cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; '),
      }),
      [await deckUploadZip({ 1: pilotDeckSpec() })],
      plan.id,
    )
    const deck = await fixtureDeck(fx.payload, plan.id, 1)
    const savedVersionId = Number(deck.officialVersion)
    const topic = await createTopicAs(fx.payload, fx.users.editor, {
      title: `${MARK}Look at slide 3`,
      refDeckVersion: savedVersionId,
      refSlide: 3,
    })

    await page.context().clearCookies()
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/${topic.id}`)
    const opening = page.getByRole('region', { name: 'Opening post' })
    await expect(opening).toContainText('Lesson 1 · Slide 3')
    const path = `/api/deck-versions/${savedVersionId}/real-slide?slide=3&planVersion=${planVersion.id}`
    const [landing, response] = await Promise.all([
      page.context().waitForEvent('page', { timeout: 150_000 }),
      page.context().waitForEvent('response', {
        predicate: (res) => res.url() === `${BASE}${path}`,
        timeout: 150_000,
      }),
      opening.getByRole('link', { name: 'Open presentation, opens in a new tab' }).click(),
    ])
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toBe('application/pdf')
    expect(response.headers()['content-disposition']).toBe('inline; filename="slide-3.pdf"')
    await expect(landing).toHaveURL((url) => `${url.pathname}${url.search}` === path)
    await landing.close()
  })

  test('a tagged post about a slide shows in Most discussed, and its link lists the topic', async ({
    page,
  }) => {
    const title = `${MARK}Slide 5 has a mistake`
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/new?deckVersion=${deckVersionId}`)
    await expect(page.getByText("Please don't write students' names or ID numbers.")).toBeVisible()
    await page.getByLabel('Title').fill(title)
    await page.getByLabel('Post', { exact: true }).fill('The label points at the wrong part.')
    await page.getByLabel('Which slide?').selectOption('5')
    await page.getByRole('button', { name: 'Mistake', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Mistake', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await page.getByRole('button', { name: 'Post', exact: true }).click()
    await page.waitForURL(/\/discuss\/\d+$/)
    const opening = page.getByRole('region', { name: 'Opening post' })
    await expect(opening).toContainText(`${SUBSTRAND_NAME} · Lesson 1 · Slide 5`)
    await expect(opening.getByText('Mistake', { exact: true })).toBeVisible()

    await page.goto(`${BASE}/discuss`)
    const listed = page.locator('.disc-row', { hasText: title })
    await expect(listed).toContainText(
      `${fx.users.teacher.name} · ${MARK}Biology · Grade 12 · ${SUBSTRAND_NAME} · Lesson 1 · Slide 5`,
    )
    await expect(listed.getByText('Mistake', { exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Most discussed' }).click()
    await page.waitForURL(/\/discuss\/most-discussed$/)
    await page.getByLabel('Show', { exact: true }).selectOption('slide')
    await page.getByLabel('Period').selectOption('all')
    await page.getByLabel('Tag', { exact: true }).selectOption('mistake')
    await page.getByRole('button', { name: 'Show', exact: true }).click()
    await page.waitForURL(/tag=mistake/)
    const row = page.getByRole('row', {
      name: new RegExp(`${SUBSTRAND_NAME} · Lesson 1 · Slide 5 · v1\\.0\\.2`),
    })
    await expect(row.getByRole('cell')).toHaveText([/Slide 5/, '1', '1', '0', /\d{4}/])
    await row.getByRole('link').click()
    await page.waitForURL(/\/discuss\?about=slide/)
    await expect(page.getByRole('heading', { name: /^Discussions about .*Slide 5/ })).toBeVisible()
    await expect(page.locator('.disc-row')).toHaveCount(1)
    await expect(page.getByRole('link', { name: title })).toBeVisible()
  })

  test('a note made on a slide waits under Notes for later, and is posted from there', async ({
    page,
  }) => {
    const text = `${MARK}Too many words on this slide`
    await loginAs(page, fx, 'editor')
    const editorUrl = `${BASE}/admin/collections/deck-versions/${deckVersionId}`
    await page.goto(editorUrl)
    await page
      .getByRole('navigation', { name: 'Slide list' })
      .getByRole('button', { name: /^3 · / })
      .click()
    await page.getByRole('button', { name: 'Note for later' }).click()
    const box = page.getByRole('dialog', { name: 'Note for later' })
    await expect(box).toContainText("Please don't write students' names or ID numbers.")
    await box.getByRole('button', { name: 'Too long', exact: true }).click()
    await box.getByLabel('Note', { exact: true }).fill(text)
    await box.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(box).toBeHidden()
    await expect(page.getByText('Note saved.')).toBeVisible()
    // The teacher is still on the same slide.
    expect(page.url()).toBe(editorUrl)
    await expect(page.getByTestId('quick-preview')).toBeVisible()

    await page.goto(`${BASE}/discuss`)
    const notes = page.locator('#notes-for-later')
    await expect(notes).toContainText('Notes for later (1)')
    await expect(notes).toContainText(`Presentation: ${LABEL}`)
    await expect(notes).toContainText('Slide 3 · Too long')
    await expect(notes).toContainText(text)
    await notes.getByRole('link', { name: 'Post to forum' }).click()
    await page.waitForURL(/\/discuss\/new\?note=\d+$/)
    await expect(page.locator('.disc-picker')).toContainText(`Presentation reference: ${LABEL}`)
    await expect(page.getByLabel('Which slide?')).toHaveValue('3')
    await expect(page.getByRole('button', { name: 'Too long', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByLabel('Post', { exact: true })).toHaveValue(text)
    await page.getByLabel('Title').fill(`${MARK}Slide 3 is too long`)
    await page.getByRole('button', { name: 'Post', exact: true }).click()
    await page.waitForURL(/\/discuss\/\d+(\?|$)/)
    await expect(page.getByText(text)).toBeVisible()
    const opening = page.getByRole('region', { name: 'Opening post' })
    await expect(opening).toContainText(`${SUBSTRAND_NAME} · Lesson 1 · Slide 3`)
    await expect(opening.getByText('Too long', { exact: true })).toBeVisible()
    const topicPath = new URL(page.url()).pathname

    await page.goto(`${BASE}/discuss`)
    await expect(notes).toContainText('Notes for later (0)')
    await notes.getByText('Posted notes (1)').click()
    await expect(notes.getByText('Posted', { exact: true })).toBeVisible()
    await expect(notes.getByRole('link', { name: 'Open the discussion' })).toHaveAttribute(
      'href',
      topicPath,
    )
  })

  test('a Teacher without editing access notes a lesson, sees the count and deletes the note', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${planId}`)
    const lesson = page.locator('details#lesson-2')
    await lesson.locator('> summary').click()
    await lesson.getByRole('button', { name: 'Note for later' }).click()
    const box = page.getByRole('dialog', { name: 'Note for later' })
    await box.getByRole('button', { name: 'Idea', exact: true }).click()
    await box.getByRole('button', { name: 'Save', exact: true }).click()
    const count = lesson.getByRole('link', { name: 'You have 1 note on this lesson' })
    await expect(count).toBeVisible()
    await expect(lesson).toHaveAttribute('open', '')
    await count.click()
    await page.waitForURL(/\/discuss#notes-for-later$/)
    const notes = page.locator('#notes-for-later')
    await expect(notes).toContainText('Notes for later (1)')
    await expect(notes).toContainText('Lesson 2 · Idea')
    await notes.getByRole('button', { name: 'Delete' }).click()
    await page
      .getByRole('dialog', { name: 'Delete this note' })
      .getByRole('button', { name: 'Delete', exact: true })
      .click()
    await expect(notes).toHaveCount(0)
  })

  test('a reply can name a slide and leads back to the lesson if its preview fails', async ({
    page,
  }) => {
    const topic = await createTopicAs(fx.payload, fx.users.editor, {
      title: `${MARK}Which slides help?`,
    })
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/${topic.id}`)
    await page.getByLabel('Reply', { exact: true }).fill('This one is hard to follow.')
    await page.getByRole('button', { name: 'Add lesson reference' }).click()
    await page.getByLabel('Find a lesson by its title').fill(`${MARK}Sharing plan`)
    await page.getByRole('button', { name: new RegExp(`${MARK}Sharing plan`, 'i') }).click()
    await page
      .getByRole('button', { name: 'Add reference: Lesson 1 presentation v1.0.2', exact: true })
      .click()
    await expect(page.locator('.disc-picker')).toContainText(`Presentation reference: ${LABEL}`)
    await page.getByLabel('Which slide?').selectOption('5')
    await page.getByRole('button', { name: 'Post reply' }).click()
    await page.waitForURL(/#reply-1$/)
    const reply = page.locator('#reply-1')
    await expect(reply).toContainText(`${SUBSTRAND_NAME} · Lesson 1 · Slide 5`)
    await expect(reply).toContainText('Version 1.0.2')

    // The sharing fixture's lesson plan predates ARES IDs, so it cannot build the slide.
    const [landing] = await Promise.all([
      page.context().waitForEvent('page'),
      reply.getByRole('link', { name: 'Open presentation, opens in a new tab' }).click(),
    ])
    await expect(landing.getByRole('heading', { name: 'Slide preview unavailable' })).toBeVisible()
    await expect(landing.getByText(/^This lesson plan has no ARES IDs/)).toBeVisible()
    await landing.getByRole('link', { name: 'Open the lesson plan' }).click()
    await expect(landing).toHaveURL((url) => url.pathname === `/lessons/${planId}`)
    await expectPresentationBoxOpen(landing)
    await landing.close()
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
    await expectPresentationBoxOpen(page)
  })

  test('a first sign-in from an emailed link keeps the presentation open under the Welcome tour', async ({
    page,
  }) => {
    // A new browser: nothing pre-dismissed, so the Welcome tour opens over the landing page.
    await fx.payload.update({
      collection: 'users',
      id: fx.users.teacher.id,
      data: { tourSeenAt: null, editingToursSeen: [] },
    })
    await clearLoginTargetBudget(fx.payload, fx.users.teacher.email.toLowerCase())
    await page.goto(`${BASE}${signInHref(presentationHref(planId, 1, deckVersionId))}`)
    await signInHere(page)
    await page.waitForURL(new RegExp(`/lessons/${planId}\\?presentation=`))
    const tour = page.getByRole('dialog')
    await expect(tour).toBeVisible()
    await tour.getByRole('button', { name: 'Skip tour' }).click()
    await expect(tour).toBeHidden()
    await expectPresentationBoxOpen(page)
  })

  test('signed out, the lesson page’s Sign in comes back to the presentation', async ({ page }) => {
    await loginAs(page, fx, 'teacher')
    await page.context().clearCookies()
    await page.goto(`${BASE}${presentationHref(planId, 1, deckVersionId)}`)
    await page.getByRole('link', { name: 'Sign in' }).click()
    await page.waitForURL(/\/login\?next=/)
    await signInHere(page)
    await page.waitForURL(new RegExp(`/lessons/${planId}\\?presentation=`))
    await expectPresentationBoxOpen(page)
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
    const expectPdfRequest = (planVersion: number) =>
      expectPresentationDownloadRequest(
        page,
        page
          .locator('.share-menu')
          .getByRole('button', { name: 'Download this presentation as PDF' }),
        `/api/decks/${deckId}/download?planVersion=${planVersion}&deckVersion=${deckVersionId}&as=pdf`,
      )
    const goneNotice = page.getByRole('status').filter({ hasText: 'was sent with' })

    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}${presentationHref(planId, 1, deckVersionId, sentWith.id)}`)
    await expectPresentationMenuOpen(page)
    await expect(page.locator('.lesson-context')).toContainText('Official')
    await expectPdfRequest(sentWith.id)
    await expect(goneNotice).toHaveCount(0)

    // A version sent with that can no longer be used (another lesson plan's, or one since deleted):
    // the version on screen is used, and the page says the download may differ from the file sent.
    for (const gone of [fx.version.id, 2147483647]) {
      await page.goto(`${BASE}${presentationHref(planId, 1, deckVersionId, gone)}`)
      await expectPresentationMenuOpen(page)
      await expectPdfRequest(officialId)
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

    await loginAs(page, fx, 'editor')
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
    await expect(page.locator('.share-menu .share-menu__heading-meta span')).toHaveText([
      'Lesson 3',
      'v1.0.4',
    ])

    const menu = page.locator('.share-menu')
    await menu.getByRole('button', { name: 'Add to favourites' }).click()
    await expect(menu.getByRole('button', { name: 'Remove from favourites' })).toBeVisible()
    await page.goto(`${BASE}/?view=favorites`)
    const row = page.locator('.substrand-row').filter({ hasText: 'Presentation · Lesson 3' })
    await expect(row).toHaveCount(1)
    await expect(page.getByText(/No favourites yet/)).toHaveCount(0)
    await row.getByRole('link', { name: /Lesson 3 deck/ }).click()
    await expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(new URL(page.url()).searchParams.get('version')).toBe(String(retained.id))
    expect(new URL(page.url()).searchParams.get('presentation')).toBe(String(version.id))
    expect(new URL(page.url()).hash).toBe('#lesson-3')
    await page.goto(`${BASE}/?view=favorites`)
    await row.getByRole('button', { name: 'Remove from favourites' }).click()
    await expect(row).toHaveCount(0)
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

    await loginAs(page, fx, 'editor')
    await page.setViewportSize(SHORT_WINDOW)
    await page.goto(`${BASE}${presentationHref(planId, 1, version.id)}`)
    // The Official page's Lesson 1 menu is the current presentation's, and stays closed.
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')
    const notice = page.getByRole('status').filter({ hasText: 'presentation' })
    // Lesson 1 is on this page too, but the page lands on the notice and its recovery link.
    await expectNoticeInView(page, notice)
    await notice.getByRole('link', { name: 'Open it in version 0.9.0' }).click()
    await page.waitForURL(new RegExp(`version=${retained.id}`))
    // Only the query changed, and the same Lesson 1 row now opens on the old presentation.
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('.share-menu .share-menu__heading-meta span')).toHaveText([
      'Lesson 1',
      'v0.9.1',
    ])
  })

  test('a presentation reference the reader cannot follow is said on the page', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${planId}?presentation=2147483647#lesson-1`)
    await expect(page.getByRole('status').filter({ hasText: 'presentation' })).toHaveText(
      'The presentation you followed is no longer available on this lesson plan.',
    )
    await expect(page.locator('#lesson-1')).toHaveAttribute('open', '')
  })

  test('a presentation link that cannot open its menu lands on the notice, whichever lesson it names', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.setViewportSize(SHORT_WINDOW)
    // Lesson 2 has no presentation and Lesson 1's is another one; both rows are on the page.
    for (const lesson of [2, 1]) {
      // A reader follows each link on a fresh page; changing only the hash would exercise the
      // in-page hash handler instead of the arrival-target logic.
      await page.goto('about:blank')
      await page.goto(`${BASE}/lessons/${planId}?presentation=2147483647#lesson-${lesson}`)
      const notice = page.getByRole('status').filter({ hasText: 'presentation' })
      await expect(notice).toHaveText(
        'The presentation you followed is no longer available on this lesson plan.',
      )
      await expectNoticeInView(page, notice)
      // The lesson the link names is still opened, below the notice.
      await expect(page.locator(`details#lesson-${lesson}`)).toHaveAttribute('open', '')
    }
  })
})
