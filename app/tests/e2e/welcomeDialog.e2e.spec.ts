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
 *   W5  "Take the Guided Tour Again" on the Guide replays it and changes nothing stored
 *   W6  on a computer the drawn top menu, lesson bar and download buttons sit as on the real page
 *   W7  on a computer the tour is wide, its drawings are the page's size, and every step is the same
 *       size, with Next in the same place
 *   W8  a click outside the tour leaves it on its step; Escape closes it, and it stays away
 *   W9  the editing-access tour follows the teacher tour on the next page load, once; finishing or
 *       skipping it keeps it away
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
 * Since issue 642 an administrator meets the teacher tour first, and the checklist appears once it
 * closes (the two are never on screen together). Its Manage checklist keeps finished rows in place, and
 * stays at 7 of 7 until someone hides it. The 7-of-7 state needs a real backup record on the server,
 * which these browser tests cannot create, so that view is covered by
 * `tests/unit/gettingStartedPanel.spec.tsx` instead.
 */
import { randomUUID } from 'node:crypto'
import { test, expect, type Locator, type Page } from '@playwright/test'

import { clearLoginTargetBudget } from '../helpers/db'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { login } from '../helpers/login'
import { welcomeDismissedKey } from '../../src/lib/welcomeDismissal'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'

let fx: RoleFixture

test.beforeAll(async () => {
  fx = await setupRoleFixture()
})

test.afterAll(async () => {
  await fx?.teardown()
})

const welcome = (page: Page) => page.getByRole('dialog', { name: /^Welcome to Maandalio, / })

const STEP_LABELS = [
  'Create a second Site admin',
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
  await expect(buttons).toHaveText(labels)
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
  await expect(welcome(page).getByRole('heading', { name: 'Find a lesson plan' })).toBeVisible()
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
  await expect(dialog.getByRole('heading', { name: 'Open a lesson plan' })).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await expect(dialog).toHaveCount(0)
})

test('W9 the editing-access tour follows the teacher tour on the next page load, once', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await loginAs(page, fx, 'editor', { showWelcome: true })
  await expect(welcome(page)).toBeVisible()
  // Never in the same page load as the teacher tour.
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await welcome(page).getByRole('button', { name: 'Skip tour' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // The editing-access tour waits for the next page load, then is shown once too.
  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
  await expect(welcome(page)).toHaveCount(0)
  const editing = page.getByRole('dialog', { name: /^You can now edit .* · Step 1 of 4$/ })
  await expect(editing).toBeVisible()
  await expect(editing.getByRole('heading', { name: 'Start editing' })).toBeVisible()
  const editingBody = editing.locator('.tour-step:not([inert]) .welcome-body')
  await expect(editingBody).toContainText('For a presentation, choose')
  await expect(
    editingBody.getByText('Presentation → Edit presentation', { exact: true }),
  ).toBeVisible()
  await expect(editingBody).toContainText("on the lesson's row.")
  // On a computer: Edit at the left, PDF, Word and Share at the right, as on the lesson page.
  await expectActionRow(editing, ['Edit', 'PDF', 'Word', 'Share ▾'], 1)
  await editing.getByRole('button', { name: 'Skip tour' }).click()
  await expect(editing).toHaveCount(0)

  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible()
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

    // Another device: a new browser that has stored nothing, signed in as the same teacher.
    const other = await browser.newContext()
    try {
      const otherPage = await other.newPage()
      await clearLoginTargetBudget(fx.payload, fx.users.teacher.email.toLowerCase())
      await login({
        page: otherPage,
        serverURL: BASE,
        user: { email: fx.users.teacher.email, password: fx.password },
      })
      expect(await otherPage.evaluate(() => window.localStorage.length)).toBe(0)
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
  await expect(dialog.getByRole('heading', { name: 'Find a lesson plan' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Back' })).toHaveCount(0)

  const steps = await walkToEnd(page)
  // Eight steps, or seven while discussions are switched off.
  expect([7, 8]).toContain(steps)
  await expect(dialog).toHaveAccessibleName(new RegExp(`· Step ${steps} of ${steps}$`))
  await expect(dialog.getByRole('heading', { name: 'Want to adapt a lesson?' })).toBeFocused()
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

test('W6 on a computer the drawn menu, lesson bar and downloads sit as on the page', async ({
  page,
}) => {
  // Desktop is where the diagrams must match the real page (owner, 2026-12-07, issue 644).
  await page.setViewportSize({ width: 1280, height: 900 })
  await loginAs(page, fx, 'teacher', { showWelcome: true })
  const dialog = welcome(page)
  const next = () => dialog.getByRole('button', { name: 'Next' }).click()

  // Step 1: the top menu sits at the right of its grey band, the initials at the far right.
  await expect(dialog.getByRole('heading', { name: 'Guided Tour:' })).toBeVisible()
  const band = await box(page, '.tour-band')
  const initials = await box(page, '.tour-band .tour-user-menu__avatar')
  const lessons = await box(page, '.tour-band .tour-app-nav__link', 'Lessons')
  // Inside the band's right padding (0.7rem), and nothing after the circle.
  expect(band.right - initials.right).toBeGreaterThanOrEqual(0)
  expect(band.right - initials.right).toBeLessThan(16)
  expect(lessons.left + lessons.width / 2).toBeGreaterThan(band.left + band.width / 2)
  expect(initials.left).toBeGreaterThan(lessons.right)
  // The drawn "Lessons" is the page's own size: same font size as the real header's, at no zoom.
  const realLessons = page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: 'Lessons', exact: true })
  const drawnLessons = dialog.locator('.tour-step:not([inert]) .tour-band .tour-app-nav__link', {
    hasText: 'Lessons',
  })
  expect(await drawnLessons.evaluate((el) => getComputedStyle(el).fontSize)).toBe(
    await realLessons.evaluate((el) => getComputedStyle(el).fontSize),
  )
  expect(
    await dialog
      .locator('.tour-step:not([inert]) .tour-band .tour-mini')
      .evaluate((el) => getComputedStyle(el).zoom),
  ).toBe('1')

  // Step 2: Overview, Lessons, then the number boxes 1 to 4, all on one line.
  await next()
  await expect(dialog.getByRole('heading', { name: 'Open a lesson plan' })).toBeVisible()
  const numbers = dialog.locator('.tour-step:not([inert]) .tour-doc-nav__lesson')
  await expect(numbers).toHaveText(['1', '2', '3', '4'])
  const tops = await numbers.evaluateAll((els) =>
    els.map((el) => Math.round(el.getBoundingClientRect().top)),
  )
  expect(new Set(tops).size).toBe(1)

  // Step 3: PDF, Word, More (a Teacher without editing access, issue 922), left to right, at the
  // right of the row.
  await next()
  await expect(dialog.getByRole('heading', { name: 'Download to print or share' })).toBeVisible()
  const buttons = dialog.locator('.tour-step:not([inert]) .tour-export-bar .btn')
  await expect(buttons).toHaveText(['PDF', 'Word', 'More ▾'])
  for (const button of await buttons.all()) await expect(button).toBeVisible()
  const lefts = await buttons.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left))
  expect(lefts).toEqual([...lefts].sort((a, b) => a - b))
  const bar = await box(page, '.tour-export-bar')
  const share = await box(page, '.tour-export-bar .share-wrap .btn')
  expect(bar.right - share.right).toBeLessThan(2)
  await expectActionRow(dialog, ['PDF', 'Word', 'More ▾'], 0)
  // The note about Word is for phones only.
  await expect(dialog.locator('.tour-step:not([inert]) .tour-word-note')).toBeHidden()

  // Step 4: the lesson row's Presentation marker (not a button), highlighted with its caption.
  await next()
  await expect(dialog.getByRole('heading', { name: 'Show it in class' })).toBeVisible()
  const marker = dialog.locator(
    '.tour-step:not([inert]) .doc-disclosure__title .lesson-presentation-marker',
  )
  await expect(marker).toHaveText('Presentation')
  await expect(marker).toHaveClass(/tour-ctl--hi/)
  await expect(dialog.locator('.tour-step:not([inert]) .doc-disclosure__title .btn')).toHaveCount(0)
  await expect(
    dialog.locator('.tour-step:not([inert]) .welcome-nav-arrow', { hasText: 'Present' }),
  ).toBeVisible()

  // The last step: the open account menu hangs under the initials at the right, What I teach in it.
  await walkToEnd(page)
  await expect(dialog.getByRole('heading', { name: 'Want to adapt a lesson?' })).toBeVisible()
  const lastBand = await box(page, '.tour-band')
  const teach = await box(page, '.tour-user-menu__dropdown .tour-ctl--hi', 'What I teach')
  expect(teach.left + teach.width / 2).toBeGreaterThan(lastBand.left + lastBand.width / 2)
})

test('W7 on a computer the tour is wide, its drawings are the page size, and every step is the same size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 })
  await loginAs(page, fx, 'teacher', { showWelcome: true })
  const dialog = welcome(page)
  await expect(dialog.getByRole('heading', { name: 'Guided Tour:' })).toBeVisible()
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
    if (title === 'Want to adapt a lesson?') {
      // The account menu, with What I teach, at the right of the dialog, as under the real initials.
      const teach = await box(page, '.tour-user-menu__dropdown .tour-ctl--hi', 'What I teach')
      expect(teach.left + teach.width / 2).toBeGreaterThan(first!.x + first!.width / 2)
    }
  })
  expect(seen).toContain('Want to adapt a lesson?')
  await expect(primary).toHaveText('Start browsing')
})

test('W5 Take the Guided Tour Again on the Guide replays it and changes nothing stored', async ({
  page,
}) => {
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/guide`)
  await expect(welcome(page)).toHaveCount(0)
  const stored = () => page.evaluate(() => JSON.stringify({ ...window.localStorage }))
  const before = await stored()
  const accountBefore = await accountTourSeenAt()
  expect(accountBefore).not.toBeNull()

  await page.getByRole('button', { name: 'Take the Guided Tour Again' }).click()
  await expect(welcome(page)).toHaveAccessibleName(/· Step 1 of \d+$/)
  await walkToEnd(page)
  await welcome(page).getByRole('button', { name: 'Start browsing' }).click()
  await expect(welcome(page)).toHaveCount(0)
  expect(await stored()).toBe(before)
  expect(await accountTourSeenAt()).toBe(accountBefore)

  // Escape closes it, like Skip tour.
  await page.getByRole('button', { name: 'Take the Guided Tour Again' }).click()
  await expect(welcome(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(welcome(page)).toHaveCount(0)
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
    // The teacher tour comes first; the checklist waits until it is closed.
    await expect(welcome(page)).toHaveAccessibleName(/· Step 1 of \d+$/)
    await welcome(page).getByRole('button', { name: 'Skip tour' }).click()
    const dialog = welcome(page)
    const go = dialog.getByRole('button', { name: 'Go to Manage' })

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
    await expect(dialog).toHaveCount(0)
    await page.reload()
    await expect(dialog).toHaveCount(0)
    await page.request.post(`${BASE}/api/users/logout`)
    await loginAs(page, fx, 'siteAdmin', { showWelcome: true })

    // Go to Manage acknowledges the welcome and opens Manage at the top, with the checklist visible.
    await expect(dialog).toBeVisible()
    await go.click()
    await expect(page).toHaveURL(/\/admin(\?|$)/)
    await expect(welcome(page)).toHaveCount(0)
    const panel = page.getByRole('region', { name: /Getting started:/ })
    await expect(panel).toBeVisible()
    const rows = panel.getByRole('listitem')
    await expect(rows).toHaveCount(7)
    for (const [index, label] of STEP_LABELS.entries()) {
      await expect(rows.nth(index)).toContainText(label)
    }
    await expect(
      panel.getByRole('button', { name: 'Mark done: Test Word and PDF downloads' }),
    ).toBeVisible()
    await expect(
      panel.getByRole('button', { name: 'Mark done: Assign subject-grade admins' }),
    ).toBeVisible()
    await expect(panel.getByRole('button', { name: /^Mark done/ })).toHaveCount(2)
    await expect(panel.getByRole('button', { name: 'Hide this' })).toBeVisible()

    if (admins === 1) {
      await expect(
        panel.getByRole('link', { name: 'Not done: Create a second Site admin' }),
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
        panel.getByRole('link', { name: 'Done: Create a second Site admin' }),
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
    await anotherPage.goto(`${BASE}/admin`)
    const otherPanel = anotherPage.getByRole('region', { name: /Getting started:/ })
    await expect(
      otherPanel.getByRole('link', { name: 'Done: Test Word and PDF downloads' }),
    ).toBeVisible()

    await panel.getByRole('button', { name: 'Hide this' }).click()
    await expect(panel).toHaveCount(0)
    await anotherPage.reload()
    await expect(otherPanel).toHaveCount(0)
    const review = anotherPage.getByRole('button', { name: 'Review setup items' })
    await expect(review).toBeVisible()
    await expect(anotherPage.getByRole('heading', { name: 'Manage' })).toBeVisible()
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
  await page.goto(`${BASE}/admin`)
  await expect(page.getByRole('button', { name: 'Review setup items' })).toHaveCount(0)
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

test('an administrator meets the tour first, then the checklist once it closes', async ({
  page,
}) => {
  // A grant made now is unread, so the checklist is due as soon as the tour has closed.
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
  const tour = welcome(page)
  await expect(tour).toHaveAccessibleName(/· Step 1 of \d+$/)
  const checklist = page.getByRole('dialog', {
    name: `You now look after ${fx.subject.name}, Grade 12`,
  })
  await expect(checklist).toHaveCount(0)

  await tour.getByRole('button', { name: 'Skip tour' }).click()
  await expect(tour).toHaveCount(0)
  await expect(checklist).toBeVisible()
  await expect(checklist.getByRole('button', { name: 'Go to Roles & Access' })).toBeDisabled()
})
