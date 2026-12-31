/**
 * The first-login Welcome dialog in a real browser.
 *
 * Every other browser spec signs in with the dialog pre-dismissed (`loginAs` in `helpers/e2e.ts`),
 * because it is a modal over the whole page and those specs test the pages behind it. This one keeps
 * it, so pre-dismissing everywhere else does not leave the dialog untested:
 *
 *   W1  a new account sees it once: after Skip tour, it does not come back
 *   W2  a reload part-way through brings it back from step 1
 *   W3  walking the tour to its end, then following its Guide link, closes it for good
 *   W4  every step fits a 320px and a 360px phone with no sideways scrolling, buttons reachable
 *   W5  "Take the guided tour again" in the Guide menu replays it and changes nothing stored
 *   W5b the replay includes editing access granted since the page loaded
 *   W6  on a computer each drawing sits beside its real page in the desktop screenshots
 *   W7  on a computer the tour is wide, its drawings are the page's size, and every step is the same
 *       size, with Next in the same place
 *   W8  a click outside the tour leaves it on its step; Escape closes it, and it stays away
 *   W9  granting editing access shows the editing tour once on the next page load
 *   W10 skipping it in one browser keeps it away in another (issue 730: remembered on the account)
 *   W11 the same after finishing it
 *   W12 a browser that remembers it from before issue 730 shows nothing and saves it to the account
 *
 * Since issue 634 the welcome is a short guided tour: `<title> · Step N of M`, Back / Next, Skip tour.
 *
 * ⚑ It used to come back on every page load unless "Don't show this again" was ticked — reported as
 * popping up relentlessly (operator, 2026-10-20). Once means once: finished or skipped.
 *
 * ⚑ Since issue 671 it counts as seen only when it is finished, skipped, left with Escape, or left by a
 * link inside it (superseding "seen on appearance", 2026-10-20). A click outside does not close it, and
 * it has no ×: a reload part-way through brings it back from step 1.
 *
 * The Site administrator welcome is an introduction: seven plain steps and an immediate "Go to Manage".
 * An administrator meets the checklist first, and the teacher tour once it closes (owner decision
 * 2026-12-28, superseding issue 642's order; the two are never on screen together). Its Manage checklist keeps finished rows in place, and
 * stays at 7 of 7 until someone hides it. The 7-of-7 state needs a real backup record on the server,
 * which these browser tests cannot create, so that view is covered by
 * `tests/unit/gettingStartedPanel.spec.tsx` instead.
 */
import { randomUUID } from 'node:crypto'
import { test, expect, type Locator, type Page } from '@playwright/test'
import sharp from 'sharp'

import { storeDeckSpec } from '../../src/decks/storage'
import type { DeckVersion } from '../../src/payload-types'

import { clearLoginTargetBudget } from '../helpers/db'
import { E2E_BASE as BASE, loginAs, loginUser } from '../helpers/e2e'
import { login } from '../helpers/login'
import { welcomeDismissedKey } from '../../src/lib/welcomeDismissal'
import {
  createUserVerified,
  createVersionFixture,
  deleteUserFixture,
  MARK,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'

import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

let fx: RoleFixture

test.beforeAll(async () => {
  fx = await setupRoleFixture()
  await setForumEnabled(fx.payload, true)
})

test.afterAll(async () => {
  await fx?.teardown()
})

/** Plays the tour again from the Guide menu in the page's header (issue 1448). */
async function replayTour(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Primary' })
  await nav.getByRole('button', { name: 'Guide', exact: true }).click()
  await nav.getByRole('button', { name: 'Take the guided tour again' }).click()
}

const welcome = (page: Page) => page.getByRole('dialog', { name: /^Welcome to Content Manager, / })

const SECOND_ADMIN_INSTRUCTIONS =
  'Add a second Site administrator: add them with Add people and let them sign in once. Then, on a computer, open their row in People, tick Site administrator and choose Save access.'

const STEP_LABELS = [
  'Add a second Site administrator',
  'Check that backups are running',
  'Set the school name',
  'Upload lesson plans, presentations and documents',
  'Test Word and PDF downloads',
  'Add your teachers',
  'Assign subject-grade admins',
]

test('W1 a new account sees it once, and skipping it keeps it away', async ({ page }) => {
  await loginAs(page, fx, 'teacher', { showWelcome: true })
  await expect(welcome(page)).toBeVisible()
  await expect(welcome(page).getByRole('checkbox')).toHaveCount(0)
  await expect(welcome(page).getByRole('button', { name: 'Dismiss' })).toHaveCount(0)

  await welcome(page).getByRole('button', { name: 'Skip tour' }).click()
  await expect(welcome(page)).toHaveCount(0)

  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await expect(welcome(page)).toHaveCount(0)
  await page.goto(`${BASE}/guide`)
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await expect(welcome(page)).toHaveCount(0)
})

/**
 * The drawn action row in the step on screen holds `labels` left to right, as the lesson page lays it
 * out: the first `lead` buttons (Edit) at the left, and the rest (PDF, Word,
 * Share) as one group at the right, each close to the next (the page's 0.6rem gap, scaled).
 */
async function expectActionRow(dialog: Locator, labels: string[], lead: number) {
  const row = dialog.locator('.tour-step:not([inert]) .tour-export-bar')
  const buttons = row.locator('.btn')
  await expect(buttons).toHaveText(labels, { useInnerText: true })
  const rects = await buttons.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right }
    }),
  )
  for (let i = lead + 1; i < rects.length; i += 1) {
    const gap = rects[i].left - rects[i - 1].right
    expect(gap, `${labels[i - 1]} to ${labels[i]}`).toBeGreaterThan(0)
    expect(gap, `${labels[i - 1]} to ${labels[i]}`).toBeLessThan(16)
  }
  const bar = await row.boundingBox()
  expect(bar!.x + bar!.width - rects[rects.length - 1].right).toBeLessThan(2)
  if (lead > 0) {
    // The first button is in the row's left half, not pushed right with the group; its caption is
    // centred under it, so the button itself can sit a little in from the row's edge.
    expect(rects[0].right - bar!.x, `${labels[0]} in the left half`).toBeLessThan(bar!.width / 2)
    expect(rects[lead].left - rects[lead - 1].right, `${labels[lead - 1]} apart`).toBeGreaterThan(
      16,
    )
    // Its caption stays inside the drawing, not past the drawing's left edge.
    // The caption's text, not its box: a caption with no width still draws its text past the box.
    const drawing = await dialog.locator('.tour-step:not([inert]) .tour-diagram').boundingBox()
    const captionText = await dialog
      .locator('.tour-step:not([inert]) .tour-export-bar .welcome-nav-arrow')
      .evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return range.getBoundingClientRect().left
      })
    expect(captionText, `${labels[0]} caption inside the drawing`).toBeGreaterThanOrEqual(
      drawing!.x,
    )
  }
}

test('W2 a reload part-way through brings the tour back from step 1', async ({ page }) => {
  await loginAs(page, fx, 'teacher', { showWelcome: true })
  await expect(welcome(page)).toBeVisible()
  await welcome(page).getByRole('button', { name: 'Next' }).click()
  await welcome(page).getByRole('button', { name: 'Next' }).click()
  await expect(welcome(page)).toHaveAccessibleName(/· Step 3 of \d+$/)

  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await expect(welcome(page)).toHaveAccessibleName(/· Step 1 of \d+$/)
  await expect(welcome(page).getByRole('heading', { name: 'Guided Tour' })).toBeVisible()
})

test('W8 a click outside the tour leaves it on its step; Escape closes it, and it stays away', async ({
  page,
}) => {
  await loginAs(page, fx, 'teacher', { showWelcome: true })
  const dialog = welcome(page)
  await dialog.getByRole('button', { name: 'Next' }).click()
  await expect(dialog).toHaveAccessibleName(/· Step 2 of \d+$/)

  // The top-left corner is the backdrop, not the dialog: a click or tap there must not close it.
  await page.mouse.click(5, 5)
  await expect(dialog).toHaveAccessibleName(/· Step 2 of \d+$/)
  await expect(dialog.getByRole('heading', { name: 'Find your lesson plans' })).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await expect(dialog).toHaveCount(0)
})

test('W9 granting editing access shows the editing tour once on the next page load', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const teacher = await createUserVerified(fx.payload, {
    name: `${MARK}Newly granted access`,
    email: `grant-${randomUUID()}@example.com`,
    password: fx.password,
  })
  await createVersionFixture(fx.payload, {
    planId: fx.plan.id,
    subjectGradeId: fx.subjectGrade.id,
    semver: '1.0.1',
    authorId: fx.users.editor.id,
  })
  await loginUser(page, fx, teacher, { showWelcome: true })
  await expect(welcome(page)).toBeVisible()
  await welcome(page).getByRole('button', { name: 'Skip tour' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  const versionLine = page.locator('article.lesson .lesson-context')
  await expect(versionLine).toHaveCount(0)

  await fx.payload.update({
    collection: 'users',
    id: teacher.id,
    data: { assignments: [{ subjectGrade: fx.subjectGrade.id, role: 'editor' }] },
  })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.reload()
  const editing = page.getByRole('dialog', { name: /^You can now edit / })
  await expect(editing).toHaveAccessibleName(/· Step 1 of 4$/)
  await expect(editing.getByRole('heading', { name: 'Start editing' })).toBeVisible()
  const editingBody = editing.locator('.tour-step:not([inert]) .welcome-body')
  await expect(editingBody).toContainText("Presentation → Edit presentation on the lesson's row.")
  await expectActionRow(editing, ['Edit', 'PDF', 'Word', 'Share ▾'], 1)

  const next = editing.getByRole('button', { name: 'Next' })
  await next.click()
  await expect(editingBody).toContainText('Save as new version')
  await expect(editingBody).toContainText('Save as draft puts unfinished work aside, just for you.')
  await next.click()
  await next.click()
  await expect(
    editing.getByRole('heading', { name: 'Who decides what teachers download' }),
  ).toBeVisible()
  for (const text of [
    'version numbers',
    'versions chip',
    'Compare',
    'list of saved versions',
    'Teachers download the Official version.',
  ]) {
    await expect(editingBody).toContainText(text)
  }
  await editing.getByRole('button', { name: 'Got it' }).click()
  await expect(editing).toHaveCount(0)
  await expect
    .poll(async () => {
      const user = await fx.payload.findByID({ collection: 'users', id: teacher.id })
      return user.editingToursSeen?.map((entry) => entry.subjectGradeId) ?? []
    })
    .toContain(fx.subjectGrade.id)
  await expect(versionLine).toContainText('Lesson version 1.0.0 · Official')
  const details = page.locator('article.lesson .lesson-details')
  await details.locator('summary').click()
  await expect(details.getByRole('button', { name: '2 versions ▾' })).toBeVisible()
  await expect(details.getByRole('link', { name: 'Compare' })).toBeVisible()

  await page.reload()
  await expect(versionLine).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

/** When the account records the teacher tour as seen (issue 730), or null. */
const accountTourSeenAt = async () =>
  (await fx.payload.findByID({ collection: 'users', id: fx.users.teacher.id, depth: 0 }))
    .tourSeenAt ?? null

for (const [id, how] of [
  ['W10', 'skipping'],
  ['W11', 'finishing'],
] as const) {
  test(`${id} ${how} the tour in one browser keeps it away in another`, async ({
    page,
    browser,
  }) => {
    await loginAs(page, fx, 'teacher', { showWelcome: true })
    await expect(welcome(page)).toBeVisible()
    if (how === 'skipping') {
      await welcome(page).getByRole('button', { name: 'Skip tour' }).click()
    } else {
      await walkToEnd(page)
      await welcome(page).getByRole('button', { name: 'Start browsing' }).click()
    }
    await expect(welcome(page)).toHaveCount(0)
    await expect.poll(accountTourSeenAt).not.toBeNull()

    // Another device: a fresh browser context, signed in as the same teacher.
    const other = await browser.newContext()
    try {
      const otherPage = await other.newPage()
      await clearLoginTargetBudget(fx.payload, fx.users.teacher.email.toLowerCase())
      await login({
        page: otherPage,
        serverURL: BASE,
        user: { email: fx.users.teacher.email, password: fx.password },
      })
      // Signing in can store an app choice. The tour must stay away without a local dismissal.
      const dismissal = await otherPage.evaluate(
        (key) => window.localStorage.getItem(key),
        welcomeDismissedKey(fx.users.teacher.id),
      )
      expect(dismissal).toBeNull()
      await expect(otherPage.getByRole('navigation', { name: 'Primary' })).toBeVisible()
      await expect(welcome(otherPage)).toHaveCount(0)
      await otherPage.goto(`${BASE}/guide`)
      await expect(otherPage.getByRole('navigation', { name: 'Primary' })).toBeVisible()
      await expect(welcome(otherPage)).toHaveCount(0)
    } finally {
      await other.close()
    }
  })
}

test('W12 a browser that remembers the tour from before shows nothing and saves it to the account', async ({
  page,
}) => {
  // Stored the way every browser stored it before issue 730; `showWelcome` clears the account's record.
  await page.addInitScript(
    (key) => window.localStorage.setItem(key, '1'),
    welcomeDismissedKey(fx.users.teacher.id),
  )
  await loginAs(page, fx, 'teacher', { showWelcome: true })
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await expect.poll(accountTourSeenAt).not.toBeNull()
  await expect(welcome(page)).toHaveCount(0)
})

/**
 * Clicks Next from the current step to the last, checking each step on the way; returns the number of
 * steps. It counts on from the step the tour is on, so a test can start the walk part-way through.
 */
async function walkToEnd(page: Page, check: () => Promise<void> = async () => {}) {
  const line = await welcome(page).locator('[aria-live="polite"]').textContent()
  const current = / · Step (\d+) of \d+$/.exec(line ?? '')
  expect(current, `the tour's step line: ${line}`).not.toBeNull()
  let steps = Number(current![1])
  await check()
  while (await welcome(page).getByRole('button', { name: 'Next' }).count()) {
    await welcome(page).getByRole('button', { name: 'Next' }).click()
    steps += 1
    await expect(welcome(page)).toHaveAccessibleName(new RegExp(`· Step ${steps} of \\d+$`))
    await check()
  }
  return steps
}

test('W3 walking the tour to its end, then following its Guide link, closes it', async ({
  page,
}) => {
  // Each test has a fresh browser, so this account's first visit is new again here.
  await loginAs(page, fx, 'teacher', { showWelcome: true })
  const dialog = welcome(page)
  await expect(dialog.getByRole('heading', { name: 'Guided Tour' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Back' })).toHaveCount(0)

  const steps = await walkToEnd(page)
  // Classroom Navigator is installed by default, so its step is in the tour.
  expect(steps).toBe(7)
  await expect(dialog).toHaveAccessibleName(new RegExp(`· Step ${steps} of ${steps}$`))
  await expect(dialog.getByRole('heading', { name: 'Message someone directly' })).toBeFocused()
  await expect(dialog.getByRole('button', { name: 'Skip tour' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Start browsing' })).toBeVisible()

  await dialog.getByRole('link', { name: 'Guide' }).click()
  await expect(page).toHaveURL(/\/guide/)
  await expect(welcome(page)).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await expect(welcome(page)).toHaveCount(0)
})

for (const width of [320, 360]) {
  test(`W4 every step fits a ${width}px phone without sideways scrolling`, async ({ page }) => {
    await page.setViewportSize({ width, height: 568 })
    await loginAs(page, fx, 'teacher', { showWelcome: true })
    const dialog = welcome(page)
    await expect(dialog).toBeVisible()
    await walkToEnd(page, async () => {
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0)
      const primary = dialog.getByRole('button', { name: /^(Next|Start browsing)$/ })
      await expect(primary).toBeInViewport()
    })
    await dialog.getByRole('button', { name: 'Start browsing' }).click()
    await expect(welcome(page)).toHaveCount(0)
  })
}

for (const [width, height] of [
  [360, 740],
  [393, 852],
  [1280, 800],
]) {
  test(`the tour overview fits without scrolling at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await loginAs(page, fx, 'teacher', { showWelcome: true })
    const dialog = welcome(page)
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('heading', { name: 'Guided Tour' })).toBeVisible()
    await expect(dialog.getByRole('listitem')).toHaveText([
      'Find your lesson plans',
      'Open a plan and download it',
      'Show it in class',
      'Join group discussions',
      'Go to Classroom Navigator',
      'Message someone directly',
    ])
    expect(await dialog.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0)
    // The drawn header has the icon at every width, scaled with the drawing (issue 1305).
    const icon = await box(page, '.tour-band .brand__icon')
    expect(icon.width).toBeCloseTo(width < 900 ? 44 * 0.8 : 44, 0)
    if (width === 360) {
      await test.info().attach('tour-overview-360x740', {
        body: await page.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      })
    }
  })
}

/** The rectangle of the one element `selector` (optionally holding `text`) in the step on screen. */
const box = async (page: Page, selector: string, text?: string) => {
  const rect = await welcome(page)
    .locator(`.tour-step:not([inert]) ${selector}`, { hasText: text })
    .boundingBox()
  expect(rect, selector).not.toBeNull()
  return {
    left: rect!.x,
    right: rect!.x + rect!.width,
    top: rect!.y,
    bottom: rect!.y + rect!.height,
    width: rect!.width,
  }
}

test('W6 at 1280px each teacher-tour drawing matches the real controls', async ({ page }) => {
  test.setTimeout(60_000)
  const width = 1280
  const height = 900
  await page.setViewportSize({ width, height })
  const teacher = await createUserVerified(fx.payload, {
    name: `${MARK}Tour comparison`,
    email: `compare-${randomUUID()}@example.com`,
    password: fx.password,
    teaches: [fx.subjectGrade.id],
  })
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK}Tour presentation`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: fx.version.meta!.substrand_id!,
      lessonNumber: 1,
      importFingerprint: 'welcome-tour-test',
    },
  })
  const spec = pilotDeckSpec()
  const version = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
      aids: [
        {
          kind: 'reference_sheet',
          title: 'Cell structures',
          slide: spec.slides[0]!.title,
          intro: 'Compare these cell structures.',
          sections: [{ text: 'Name a part of the cell.' }],
        },
      ],
    },
  })
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: version.id },
  })
  for (const body of ['About the lesson', 'About the presentation']) {
    await fx.payload.create({
      collection: 'messages',
      data: { sender: fx.users.editor.id, recipient: teacher.id, body: `${MARK}${body}` },
    })
  }

  await loginUser(page, fx, teacher)
  const real = await page.context().newPage()
  await real.setViewportSize({ width, height })
  await real.goto(BASE)
  await page.goto(`${BASE}/guide`)
  await replayTour(page)
  const dialog = welcome(page)
  const drawing = dialog.locator('.tour-step:not([inert]) .tour-diagram')
  const next = () => dialog.getByRole('button', { name: 'Next' }).click()
  async function attachPair(name: string) {
    const tour = await page.screenshot({ animations: 'disabled', scale: 'css' })
    const live = await real.screenshot({ animations: 'disabled', scale: 'css' })
    const pair = await sharp({
      create: { width: 2 * width, height, channels: 3, background: '#fff' },
    })
      .composite([
        { input: tour, left: 0, top: 0 },
        { input: live, left: width, top: 0 },
      ])
      .png()
      .toBuffer()
    await test.info().attach(name, { body: pair, contentType: 'image/png' })
  }

  await expect(dialog.getByRole('heading', { name: 'Guided Tour' })).toBeVisible()
  const band = await box(page, '.tour-band')
  const initials = await box(page, '.tour-band .tour-user-menu__avatar')
  const lessons = await box(page, '.tour-band .tour-app-nav__link', 'Lessons')
  expect(band.right - initials.right).toBeGreaterThanOrEqual(0)
  expect(band.right - initials.right).toBeLessThan(16)
  expect(lessons.left + lessons.width / 2).toBeGreaterThan(band.left + band.width / 2)
  expect(initials.left).toBeGreaterThan(lessons.right)
  const realNav = real.getByRole('navigation', { name: 'Primary' })
  const realLessons = realNav.getByRole('link', { name: 'Lessons', exact: true })
  const drawnLessons = drawing.locator('.tour-app-nav__link', { hasText: 'Lessons' })
  expect(await drawnLessons.evaluate((el) => getComputedStyle(el).fontSize)).toBe(
    await realLessons.evaluate((el) => getComputedStyle(el).fontSize),
  )
  await expect(drawing.locator('.tour-app-nav')).toHaveCSS('zoom', '1')
  await attachPair('01 Guided Tour')

  await next()
  await expect(dialog.getByRole('heading', { name: 'Find your lesson plans' })).toBeVisible()
  const tabs = real.locator('.lp-views__option')
  await expect(real.getByRole('button', { name: 'My subjects' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(drawing.locator('.lp-views__option')).toHaveText(await tabs.allInnerTexts(), {
    useInnerText: true,
  })
  const strand = real
    .locator('.strand-section')
    .filter({ has: real.locator(`a[href="/lessons/${fx.plan.id}"]`) })
  await strand.locator('summary').click()
  const row = strand
    .locator('.substrand-row')
    .filter({ has: real.locator(`a[href="/lessons/${fx.plan.id}"]`) })
  await expect(row.locator('.fav-toggle')).toBeVisible()
  await expect(drawing.locator('.fav-toggle')).toHaveClass(/tour-ctl--hi/)
  await expect(drawing.locator('.substrand-count')).toContainText('presentations')
  await attachPair('02 Find your lesson plans')

  await next()
  await real.goto(`${BASE}/lessons/${fx.plan.id}`)
  await expect(dialog.getByRole('heading', { name: 'Open a plan and download it' })).toBeVisible()
  const liveBar = real.locator('.export-bar')
  const drawnBar = drawing.locator('.tour-export-bar')
  const barItems = ['Lesson plan', /PDF\s*Word/, 'All presentations ▾', 'More ▾']
  await expect(liveBar.locator('> *')).toHaveText(barItems, { useInnerText: true })
  await expect(drawnBar.locator('.tour-export-bar__plan-label')).toHaveText('Lesson plan')
  await expectActionRow(dialog, ['PDF', 'Word', 'All presentations ▾', 'More ▾'], 0)
  await expect(drawing.locator('.tour-word-note')).toBeHidden()
  const numbers = drawing.locator('.tour-doc-nav__lesson')
  await expect(numbers).toHaveText(['1', '2', '3', '4'])
  expect(
    new Set(
      await numbers.evaluateAll((els) =>
        els.map((el) => Math.round(el.getBoundingClientRect().top)),
      ),
    ).size,
  ).toBe(1)
  await attachPair('03 Open a plan and download it')

  await next()
  await expect(dialog.getByRole('heading', { name: 'Show it in class' })).toBeVisible()
  await real.locator('#lesson-1 > summary').click()
  const liveBox = real.locator('#lesson-1-presentation')
  const drawnBox = drawing.locator('.lesson-presentation')
  await expect(liveBox).toBeVisible()
  await expect(drawnBox.locator('.lesson-presentation__title')).toHaveText(
    await liveBox.locator('strong').innerText(),
  )
  await expect(drawnBox.locator('.btn')).toHaveText(
    await liveBox.getByRole('button').allInnerTexts(),
    { useInnerText: true },
  )
  await expect(drawnBox.locator('.tour-ctl--hi')).toHaveText('PowerPoint')
  await expect(drawnBox.locator('a')).toHaveText(await liveBox.getByRole('link').innerText())
  const title = await box(page, '.lesson-presentation__title')
  const downloads = await box(page, '.lesson-presentation__downloads')
  const message = await box(page, '.lesson-presentation a')
  expect(downloads.left).toBeGreaterThan(title.right)
  expect(message.left).toBeGreaterThan(downloads.right)
  await attachPair('04 Show it in class')

  await next()
  await real.goto(`${BASE}/discuss`)
  await expect(dialog.getByRole('heading', { name: 'Join group discussions' })).toBeVisible()
  await expect(realNav.getByRole('link', { name: 'Discuss' })).toBeVisible()
  await expect(drawing.locator('.tour-app-nav__link.tour-ctl--hi')).toHaveText('Discuss')
  await attachPair('05 Join group discussions')

  await next()
  await expect(dialog.getByRole('heading', { name: 'Go to Classroom Navigator' })).toBeVisible()
  await realNav.getByRole('button', { name: 'Account menu, 2 unread messages' }).click()
  await expect(realNav.getByRole('link', { name: 'Go to Classroom Navigator' })).toBeVisible()
  await expect(drawing.locator('.tour-user-menu__classroom.tour-ctl--hi')).toHaveText(
    'Go to Classroom Navigator',
  )
  await attachPair('06 Go to Classroom Navigator')
  // Close the real menu, so the next step opens it again.
  await real.keyboard.press('Escape')
  await expect(realNav.getByRole('link', { name: 'Go to Classroom Navigator' })).toBeHidden()

  await next()
  await expect(dialog.getByRole('heading', { name: 'Message someone directly' })).toBeVisible()
  await realNav.getByRole('button', { name: 'Account menu, 2 unread messages' }).click()
  await expect(realNav.getByRole('link', { name: /Messages/ })).toBeVisible()
  await expect(drawing.locator('.tour-user-menu__item .tour-ctl--hi')).toHaveText('Messages2')
  const avatar = await box(page, '.tour-user-menu__avatar')
  const arrow = await box(page, '.tour-user-menu .welcome-nav-arrow > span')
  expect(arrow.left + arrow.width / 2).toBeCloseTo(avatar.left + avatar.width / 2, 0)
  expect(arrow.top - avatar.bottom).toBeGreaterThanOrEqual(0)
  expect(arrow.top - avatar.bottom).toBeLessThan(8)
  await attachPair('07 Message someone directly')
})

test('W7 on a computer the tour is wide, its drawings are the page size, and every step is the same size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 })
  await loginAs(page, fx, 'teacher', { showWelcome: true })
  const dialog = welcome(page)
  await expect(dialog.getByRole('heading', { name: 'Guided Tour' })).toBeVisible()
  const first = await dialog.boundingBox()
  expect(first!.width).toBeGreaterThan(640)
  const primary = dialog.getByRole('button', { name: /^(Next|Start browsing)$/ })
  const start = await primary.boundingBox()

  const seen: string[] = []
  await walkToEnd(page, async () => {
    // Every step has the first step's size, and the primary button stays where it was.
    const size = await dialog.boundingBox()
    expect(Math.abs(size!.width - first!.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(size!.height - first!.height)).toBeLessThanOrEqual(1)
    const at = await primary.boundingBox()
    expect(Math.abs(at!.x - start!.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(at!.y - start!.y)).toBeLessThanOrEqual(1)

    const title = await dialog.locator('.tour-step:not([inert]) .tour-heading').last().textContent()
    seen.push(title!)
    if (title === 'Join group discussions') {
      // No empty strip: the drawing ends at the band, just under the caption. The band's bottom gap is
      // the drawing's own padding, and the drawing's border is the last line.
      const diagram = await dialog
        .locator('.tour-step:not([inert]) .tour-diagram')
        .evaluate((el) => {
          const cs = getComputedStyle(el)
          return {
            bottom: el.getBoundingClientRect().bottom,
            pad: parseFloat(cs.paddingBottom),
            border: parseFloat(cs.borderBottomWidth),
          }
        })
      const caption = await box(page, '.welcome-nav-arrow', 'Group discussions')
      expect(diagram.bottom).toBeLessThanOrEqual(caption.bottom + diagram.pad + diagram.border + 1)
    }
    if (title === 'Message someone directly') {
      const messages = await box(page, '.tour-user-menu__dropdown .tour-ctl--hi', 'Messages')
      expect(messages.left + messages.width / 2).toBeGreaterThan(first!.x + first!.width / 2)
    }
  })
  expect(seen).toEqual([
    'Guided Tour',
    'Find your lesson plans',
    'Open a plan and download it',
    'Show it in class',
    'Join group discussions',
    'Go to Classroom Navigator',
    'Message someone directly',
  ])
  await expect(primary).toHaveText('Start browsing')
})

test('W5 the Guide menu replays it on the page they are on and changes nothing stored', async ({
  page,
}) => {
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/messages`)
  await expect(welcome(page)).toHaveCount(0)
  const stored = () => page.evaluate(() => JSON.stringify({ ...window.localStorage }))
  const before = await stored()
  const accountBefore = await accountTourSeenAt()
  expect(accountBefore).not.toBeNull()

  await replayTour(page)
  await expect(welcome(page)).toHaveAccessibleName(/· Step 1 of \d+$/)
  await walkToEnd(page)
  await welcome(page).getByRole('button', { name: 'Start browsing' }).click()
  await expect(welcome(page)).toHaveCount(0)
  await expect(page).toHaveURL(`${BASE}/messages`)
  expect(await stored()).toBe(before)
  expect(await accountTourSeenAt()).toBe(accountBefore)

  // Escape closes it, like Skip tour.
  await replayTour(page)
  await expect(welcome(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(welcome(page)).toHaveCount(0)
})

test('W5b replaying after a client navigation includes editing access granted since the page loaded', async ({
  page,
}) => {
  const teacher = await createUserVerified(fx.payload, {
    name: `${MARK}Granted while browsing`,
    email: `replay-${randomUUID()}@example.com`,
    password: fx.password,
  })
  await loginUser(page, fx, teacher)
  await page.goto(`${BASE}/messages`)
  await fx.payload.update({
    collection: 'users',
    id: teacher.id,
    data: { assignments: [{ subjectGrade: fx.subjectGrade.id, role: 'editor' }] },
  })
  // The brand is a client-side link, so the header drawn before the grant is kept.
  await page.locator('.app-header .brand').click()
  await expect(page).toHaveURL(`${BASE}/`)

  await replayTour(page)
  // The editing tour's four steps follow the teacher tour's six or seven.
  await expect(welcome(page)).toHaveAccessibleName(/· Step 1 of 1[01]$/)
})

test('a Site administrator reads a short welcome and works through setup on a phone', async ({
  page,
  browser,
}) => {
  const settings = await fx.payload.findGlobal({ slug: 'system-settings', depth: 0 })
  const { totalDocs: admins } = await fx.payload.count({
    collection: 'users',
    where: { roles: { contains: 'siteAdmin' } },
  })
  const second = await browser.newContext()
  let addedAdmin: number | undefined

  try {
    await fx.payload.updateGlobal({
      slug: 'system-settings',
      data: {
        schoolName: 'Kisumu School',
        gettingStarted: {
          finished: false,
          panelHidden: false,
          download: false,
          subjectAdmins: false,
          discussions: false,
        },
      },
    })
    await page.setViewportSize({ width: 390, height: 740 })
    await loginAs(page, fx, 'siteAdmin', { showWelcome: true })
    // The checklist comes first; the teacher tour waits until it is closed.
    const dialog = welcome(page)
    const go = dialog.getByRole('button', { name: 'Go to Manage' })
    await expect(go).toBeVisible()
    await expect(dialog).not.toHaveAccessibleName(/· Step/)

    // A short introduction: the seven labels, no checkboxes and no read count.
    const items = dialog.getByRole('listitem')
    await expect(items).toHaveText(STEP_LABELS)
    await expect(dialog.getByRole('checkbox')).toHaveCount(0)
    await expect(dialog.getByText(/read or done/)).toHaveCount(0)
    await expect(go).toBeEnabled()
    await expect(dialog.getByRole('button', { name: 'Dismiss' })).toHaveCount(0)
    const heights = await items.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().height),
    )
    const uploadStepIndex = STEP_LABELS.indexOf('Upload lesson plans, presentations and documents')
    for (const [index, height] of heights.entries()) {
      // The full upload destination can wrap on a phone; the other checklist rows stay on one line.
      expect(height).toBeLessThan(index === uploadStepIndex ? 76 : 50)
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await expect.poll(async () => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)

    await dialog.getByRole('button', { name: 'Remind me next time' }).click()
    await expect(dialog).toHaveAccessibleName(/· Step 1 of \d+$/)
    await dialog.getByRole('button', { name: 'Skip tour' }).click()
    await expect(dialog).toHaveCount(0)
    await page.reload()
    await expect(dialog).toHaveCount(0)
    await page.request.post(`${BASE}/api/users/logout`)
    await loginAs(page, fx, 'siteAdmin', { showWelcome: true })

    // Go to Manage acknowledges the welcome and opens Manage at the top, with the checklist visible.
    await expect(dialog).toBeVisible()
    await go.click()
    await expect(page).toHaveURL(/\/manage(\?|$)/)
    await expect(welcome(page)).toHaveCount(0)
    await page.setViewportSize({ width: 1280, height: 900 })
    const manageHeading = page.getByRole('heading', { name: 'Manage', exact: true })
    const setupButton = page.getByRole('link', { name: 'Set up school', exact: true })
    const reviewButton = page.getByRole('button', { name: 'Review setup', exact: true })
    await expect(setupButton).toBeVisible()
    await expect(reviewButton).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Set up this school' })).toHaveCount(0)
    const headingBox = await manageHeading.boundingBox()
    const setupBox = await setupButton.boundingBox()
    expect(headingBox).not.toBeNull()
    expect(setupBox).not.toBeNull()
    expect(setupBox!.x).toBeGreaterThanOrEqual(headingBox!.x + headingBox!.width)
    expect(Math.abs(setupBox!.y - headingBox!.y)).toBeLessThan(headingBox!.height)
    const panel = page.getByRole('region', { name: /Getting started:/ })
    await expect(panel).toBeVisible()
    const rows = panel.getByRole('listitem')
    await expect(rows).toHaveCount(7)
    for (const [index, label] of STEP_LABELS.entries()) {
      const text = index === 0 ? SECOND_ADMIN_INSTRUCTIONS : label
      await expect(rows.nth(index)).toContainText(text)
    }
    await expect(
      panel.getByRole('button', { name: 'Mark done: Test Word and PDF downloads' }),
    ).toBeVisible()
    await expect(
      panel.getByRole('button', { name: 'Mark done: Assign subject-grade admins' }),
    ).toBeVisible()
    await expect(panel.getByRole('button', { name: /^Mark done/ })).toHaveCount(2)
    await expect(panel.getByRole('button', { name: 'Hide this' })).toBeVisible()

    await page.setViewportSize({ width: 360, height: 740 })
    await expect
      .poll(async () => page.evaluate(() => document.documentElement.scrollWidth))
      .toBe(360)
    const narrowHeading = await manageHeading.boundingBox()
    const narrowSetup = await setupButton.boundingBox()
    expect(narrowHeading).not.toBeNull()
    expect(narrowSetup).not.toBeNull()
    const overlap =
      narrowHeading!.x < narrowSetup!.x + narrowSetup!.width &&
      narrowHeading!.x + narrowHeading!.width > narrowSetup!.x &&
      narrowHeading!.y < narrowSetup!.y + narrowSetup!.height &&
      narrowHeading!.y + narrowHeading!.height > narrowSetup!.y
    expect(overlap).toBe(false)

    if (admins === 1) {
      await expect(
        panel.getByRole('link', {
          name: `Not done: ${SECOND_ADMIN_INSTRUCTIONS}`,
        }),
      ).toBeVisible()
      const admin = await createUserVerified(fx.payload, {
        name: 'Second site administrator',
        email: `${MARK.toLowerCase()}second-${randomUUID()}@example.com`,
        password: fx.password,
        roles: ['siteAdmin'],
      })
      addedAdmin = admin.id
      await page.reload()
      await expect(
        panel.getByRole('link', {
          name: `Done: ${SECOND_ADMIN_INSTRUCTIONS}`,
        }),
      ).toBeVisible()
    }

    // A manual step is marked done in place: the row keeps its place and link, loses its button,
    // and the count moves on.
    const progress = panel.locator('progress')
    const previouslyDone = Number(await progress.getAttribute('value'))
    const download = panel.getByRole('button', { name: 'Mark done: Test Word and PDF downloads' })
    // A compact control: 26px at every width, phones included (owner decision 2026-12-05, issue 621).
    expect((await download.boundingBox())?.height ?? 0).toBeCloseTo(26, 0)
    await download.click()
    await expect(progress).toHaveAttribute('value', String(previouslyDone + 1))
    await expect(
      panel.getByRole('link', { name: 'Done: Test Word and PDF downloads' }),
    ).toBeVisible()
    await expect(rows.nth(4)).toContainText('Test Word and PDF downloads')
    await expect(download).toHaveCount(0)

    const anotherPage = await second.newPage()
    await loginAs(anotherPage, fx, 'siteAdmin', { showWelcome: true })
    // A new browser shows the tour first; once it is closed, the setup checklist stays away.
    await anotherPage.getByRole('button', { name: 'Skip tour' }).click()
    await expect(welcome(anotherPage)).toHaveCount(0)
    await anotherPage.goto(`${BASE}/manage`)
    const otherPanel = anotherPage.getByRole('region', { name: /Getting started:/ })
    await expect(
      otherPanel.getByRole('link', { name: 'Done: Test Word and PDF downloads' }),
    ).toBeVisible()

    await panel.getByRole('button', { name: 'Hide this' }).click()
    await expect(panel).toHaveCount(0)
    await anotherPage.reload()
    await expect(otherPanel).toHaveCount(0)
    await anotherPage.setViewportSize({ width: 1280, height: 720 })
    const review = anotherPage.getByRole('button', { name: 'Review setup' })
    await expect(
      anotherPage.getByRole('link', { name: 'Set up school', exact: true }),
    ).toBeVisible()
    await expect(anotherPage.getByRole('link', { name: 'Set up this school' })).toHaveCount(0)
    await expect(review).toBeVisible()
    await expect(anotherPage.getByRole('heading', { name: 'Manage', exact: true })).toBeVisible()
    const setupButtonBox = await anotherPage
      .getByRole('link', { name: 'Set up school' })
      .boundingBox()
    const reviewButtonBox = await review.boundingBox()
    expect(setupButtonBox).not.toBeNull()
    expect(reviewButtonBox).not.toBeNull()
    expect(reviewButtonBox!.x).toBeGreaterThanOrEqual(setupButtonBox!.x + setupButtonBox!.width)
    expect(Math.abs(reviewButtonBox!.y - setupButtonBox!.y)).toBeLessThan(2)
    await anotherPage.setViewportSize({ width: 360, height: 740 })
    await expect
      .poll(async () => anotherPage.evaluate(() => document.documentElement.scrollWidth))
      .toBe(360)
    const narrowBoxes = await Promise.all([
      anotherPage.getByRole('heading', { name: 'Manage', exact: true }).boundingBox(),
      anotherPage.getByRole('link', { name: 'Set up school', exact: true }).boundingBox(),
      review.boundingBox(),
    ])
    expect(narrowBoxes.every(Boolean)).toBe(true)
    for (let left = 0; left < narrowBoxes.length; left += 1) {
      for (let right = left + 1; right < narrowBoxes.length; right += 1) {
        const a = narrowBoxes[left]!
        const b = narrowBoxes[right]!
        const overlap =
          a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
        expect(overlap).toBe(false)
      }
    }
    await review.click()
    await expect(otherPanel).toBeVisible()
    await expect(review).toHaveCount(0)
  } finally {
    await second.close()
    if (addedAdmin) await deleteUserFixture(fx.payload, addedAdmin)
    await fx.payload.updateGlobal({
      slug: 'system-settings',
      data: { schoolName: settings.schoolName ?? null, gettingStarted: settings.gettingStarted },
    })
  }
})

test('a subject-grade administrator reads each new grant once', async ({ page }) => {
  const dialog = page.getByRole('dialog', {
    name: `You now look after ${fx.subject.name}, Grade 12`,
  })
  const account = fx.users.subjectAdmin
  const assign = (enabled: boolean) =>
    fx.payload.update({
      collection: 'users',
      id: account.id,
      user: fx.users.siteAdmin,
      data: {
        assignments: enabled ? [{ subjectGrade: fx.subjectGrade.id, role: 'subjectAdmin' }] : [],
      },
    })

  // The fixture's old grant has no date and must not show a dialog. The teacher tour comes first; skipping
  // it records it as seen, so each later sign-in in this test reaches the checklist straight away (issue 642).
  await loginAs(page, fx, 'subjectAdmin', { showWelcome: true })
  await welcome(page).getByRole('button', { name: 'Skip tour' }).click()
  await expect(welcome(page)).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  await page.goto(`${BASE}/manage`)
  await expect(page.getByRole('button', { name: 'Review setup' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Set up school', exact: true })).toHaveCount(0)
  await page.request.post(`${BASE}/api/users/logout`)

  async function giveGrant() {
    await assign(false)
    await assign(true)
    await loginAs(page, fx, 'subjectAdmin', { showWelcome: true })
    const go = dialog.getByRole('button', { name: 'Go to Roles & Access' })
    await expect(go).toBeDisabled()
    const boxes = await dialog.getByRole('checkbox').all()
    expect(boxes).toHaveLength(4)
    for (const box of boxes) await box.check()
    await expect(go).toBeEnabled()
    await go.click()
    await expect(page.getByRole('button', { name: 'Roles & Access', exact: true })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    await expect(dialog).toHaveCount(0)
    await page.request.post(`${BASE}/api/users/logout`)
  }

  await giveGrant()
  await loginAs(page, fx, 'subjectAdmin', { showWelcome: true })
  await expect(dialog).toHaveCount(0)
  await page.request.post(`${BASE}/api/users/logout`)
  await giveGrant()
})

test('an administrator meets the checklist first, then the tour on the page it opens', async ({
  page,
}) => {
  // A grant made now is unread, so the checklist is due, and so is the tour.
  const account = fx.users.subjectAdmin
  await fx.payload.update({
    collection: 'users',
    id: account.id,
    user: fx.users.siteAdmin,
    data: { assignments: [] },
  })
  await fx.payload.update({
    collection: 'users',
    id: account.id,
    user: fx.users.siteAdmin,
    data: { assignments: [{ subjectGrade: fx.subjectGrade.id, role: 'subjectAdmin' }] },
  })

  await loginAs(page, fx, 'subjectAdmin', { showWelcome: true })
  const checklist = page.getByRole('dialog', {
    name: `You now look after ${fx.subject.name}, Grade 12`,
  })
  await expect(checklist).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  for (const box of await checklist.getByRole('checkbox').all()) await box.check()
  await checklist.getByRole('button', { name: 'Go to Roles & Access' }).click()
  await expect(page).toHaveURL(/\/manage\?/)
  const tour = welcome(page)
  await expect(tour).toHaveAccessibleName(/· Step 1 of \d+$/)
  await expect(checklist).toHaveCount(0)

  // Not skipped yet, so it starts again on the next page.
  await page.goto(`${BASE}/lessons/${fx.plan.id}`)
  await expect(tour).toHaveAccessibleName(/· Step 1 of \d+$/)
  const next = tour.getByRole('button', { name: 'Next' })
  await next.click()
  await next.click()
  const liveButtons = page.locator('article.lesson .export-bar').locator('.btn')
  const drawnButtons = tour.locator('.tour-step:not([inert]) .tour-export-bar .btn')
  await expect(drawnButtons).toHaveText(await liveButtons.allInnerTexts(), { useInnerText: true })

  await tour.getByRole('button', { name: 'Skip tour' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
