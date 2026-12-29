/**
 * Manage-page coverage (IA redesign PR ③ / Codex 2026-07-01 #7) — the role-scoped functions page
 * (`src/components/AdminDashboard`) replaced both the admin lesson-plans catalogue and the versions
 * list, and is the frontend page `/manage` since issue 1116 (`/admin` redirects there). This spec drives the REAL rendered page and asserts what each role sees and the two
 * interactive flows:
 *
 *   1. Role scoping (issue 1142) — five plain headings (People, Lesson Materials, School, Reports,
 *      Server) over the boxes each role may use; `expectLayout` holds the exact list per role.
 *      ⚑ DO NOT ASSERT A BOX COUNT beyond those lists — availability is DATA-dependent (candidate
 *      versions come and go with `showSaved`, Repair with unpointed plans, Waiting for you with whoever
 *      has signed up), and every count written here has gone stale.
 *      ⚑ A panel inside Lesson plans, Presentations or Clean up documents needs its box opened first: a
 *      closed panel is `[hidden]`, absent from the accessibility tree rather than merely collapsed.
 *   2. Redirects — the retired list routes (`/admin/collections/lesson-plans`,
 *      `…/lesson-bundle-versions`), `/admin` and Payload's account page go to a frontend page.
 *   3. Repair — a pointerless plan appears in the Site-Admin Repair section (clean name, links to
 *      the plan form).
 *   4. Delete a plan (all versions) — search → select → delete removes the plan.
 *   5. The open/close boxes — grey bar, outline and 44px targets at every width, in both levels
 *      (`manageLayout.e2e.spec.ts` compares them with the lesson page).
 *
 * HOW IT RUNS (like the http suite: needs a running app + a seedable DB; Playwright is dev-only, not
 * in the Rock container gate). Seeds the shared MARK-tagged self-cleaning role fixture via the Local
 * API into the SAME DB the app serves; browse via `E2E_BASE_URL` (default `http://localhost:3000`).
 * Every seeded record's visible text carries the per-run MARK, so assertions locate exactly this
 * run's rows regardless of real corpus.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'

import { expectPairedAtBothWidths } from '../helpers/dialogs'
import { E2E_BASE as BASE, loginAs as loginAsRole, loginUser } from '../helpers/e2e'
import { openPanel, openStrands, panelRegion } from '../helpers/manageUi'
import { formDoc, recoveryHarness } from '../helpers/editRecovery'
import type { CleanupDocument } from '../../src/lib/documentCleanup'
import type { LessonBundleVersion, User } from '../../src/payload-types'
import {
  createUserVerified,
  createVersionFixture,
  deleteUserFixture,
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'

const POINTERLESS_TITLE = `${MARK}Pointerless Plan`
const DELETABLE_TITLE = `${MARK}Deletable Plan`
const CANDIDATE_TITLE = `${MARK}Plan v1.1.0`
// Two plans sharing one strand, so the delete panel's STRAND checkbox has something to select as a
// group. Strand 77 is its own strand (the base fixture's plan is 99.1), and the panel derives the
// heading from `unit.strand` + the sub-strand number, giving "Strand 77: Group Delete".
const GROUP_STRAND = 'Strand 77: Group Delete'
// Distinct WORDS, not "A"/"B": search is a token-AND substring match, so "…Plan A" would also match
// "…Plan B" (every token of the first appears in the second) and the hidden-selection assertion below
// would have nothing hidden.
const GROUP_PLAN_A = `${MARK}Group Plan Alpha`
const GROUP_PLAN_B = `${MARK}Group Plan Beta`
// ⚑ The accordion's state-preservation test needs a plan that is still there when it runs, and the
// group-delete tests above it CONSUME `GROUP_PLAN_A`/`B`. Reusing those made the suite pass or fail
// on declaration order — a dependency nothing states and any reordering breaks silently. This plan
// belongs to that one test and is deleted by nothing.
const STATE_PLAN = `${MARK}State Survives Plan`
const MANAGE_USER_NAME = `${MARK}Manage action target`
const MANAGE_USER_RENAMED = `${MARK}Manage action renamed`
const MANAGE_USER_EMAIL = `${MARK.toLowerCase()}manage-action@example.com`
const UNVERIFIED_USER_NAME = `${MARK}Manage unverified target`
const UNVERIFIED_USER_EMAIL = `${MARK.toLowerCase()}manage-unverified@example.com`
const DELETE_USER_NAME = `${MARK}Manage deletion target`
const DELETE_USER_EMAIL = `${MARK.toLowerCase()}manage-delete@example.com`

let fx: RoleFixture
let candidateVersionId: number

/**
 * The group checkboxes take their accessible name from their own label TEXT (no `aria-label`), with the
 * subject-grade added as visually-hidden text on strand groups so two "Other" strands are
 * distinguishable. `exact` matters: a subject-grade's name is a substring of every one of its strands'
 * names, so a loose match would resolve to several controls.
 */
const sgPick = (page: Page, sgLabel: string) =>
  page.getByRole('checkbox', { name: sgLabel, exact: true })
const strandPick = (page: Page, strand: string, sgLabel: string) =>
  page.getByRole('checkbox', { name: `${strand} in ${sgLabel}`, exact: true })
/**
 * A strand's open/close row (issue 1144). Its accessible name is "<strand> · <N> lesson plans in
 * <subject-grade>", so the subject-grade is filtered rather than matched, because the count sits between.
 */
const strandToggle = (page: Page, strand: string, sgLabel: string) =>
  page.getByRole('button', { name: `${strand} · ` }).filter({ hasText: `in ${sgLabel}` })

/** Thin wrapper so the many call sites below keep reading `loginAs(page, 'editor')`. */
const loginAs = (page: Page, key: RoleKey): Promise<void> => loginAsRole(page, fx, key)

/**
 * ⚑ RUNS IN THE PAGE (passed to `page.evaluate`, so it cannot use anything from this file). Returns each
 * status-table cell's content width, and the words that break across lines although they would fit on a
 * line of their own in that cell (issue 1381: "Succeede d"). A word wider than its cell may break: a long
 * path or ID is allowed to. `reference` holds the widths to judge against, from before a squeeze; null
 * judges the cells as they are.
 */
const brokenWordsInPage = (reference: number[] | null) => {
  const cells = [...document.querySelectorAll<HTMLElement>('.status-table th, .status-table td')]
  const widths = cells.map((cell) => {
    const style = getComputedStyle(cell)
    return cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  })
  const broken: string[] = []
  cells.forEach((cell, index) => {
    const limit = reference ? reference[index] : widths[index]
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? ''
      // Runs of letters and digits only: a browser may break at a hyphen, slash or colon ("internet-facing"
      // wraps after the hyphen), and that is a normal line break, not a word broken apart.
      for (const match of text.matchAll(/[\p{L}\p{N}]+/gu)) {
        const start = match.index ?? 0
        const range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, start + match[0].length)
        const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)))
        if (lines.size < 2) continue
        // The word's width on one line, in the type it is set in.
        const style = getComputedStyle(node.parentElement ?? cell)
        const probe = document.createElement('span')
        probe.textContent = match[0]
        probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font-family:${style.fontFamily};font-size:${style.fontSize};font-weight:${style.fontWeight};letter-spacing:${style.letterSpacing}`
        document.body.append(probe)
        const oneLine = probe.getBoundingClientRect().width
        probe.remove()
        if (oneLine <= limit) broken.push(match[0])
      }
    }
  })
  return { widths, broken }
}

/** Open "Lesson plans" → "Delete a plan (all versions)", the two-step most tests below need. */
const openDeletePanel = async (page: Page) => {
  await openPanel(page, 'Lesson plans')
  await openPanel(page, 'Delete a plan (all versions)')
}

/** Open one subject-grade's cell in the Roles & Access table and return its panel. */
const openAccessCell = async (page: Page, subjectGradeId: number): Promise<Locator> => {
  const cell = page.locator(`#sg-${subjectGradeId}`)
  if ((await cell.getAttribute('aria-expanded')) !== 'true') await cell.click()
  await expect(cell).toHaveAttribute('aria-expanded', 'true')
  return page.locator(`#roles-group-${subjectGradeId}`)
}

/** Search the lazy directory for exactly one fixture account and disclose its mounted details. */
const openUser = async (page: Page, email: string): Promise<Locator> => {
  await page.getByLabel('Search users by name or email').fill(email)
  const row = page.locator('.lp-users .lp-users__row').filter({ hasText: email })
  await expect(row).toBeVisible()
  const summary = row.locator('.lp-users__summary')
  if ((await summary.getAttribute('aria-expanded')) !== 'true') await summary.click()
  await expect(summary).toHaveAttribute('aria-expanded', 'true')
  return row
}

/** Accept one native confirmation while returning its exact message for consequence assertions. */
const acceptConfirmation = async (page: Page, action: () => Promise<void>): Promise<string> => {
  const message = new Promise<string>((resolve) => {
    page.once('dialog', async (dialog) => {
      const text = dialog.message()
      await dialog.accept()
      resolve(text)
    })
  })
  await action()
  return message
}

/**
 * The separator between panel ids in `?open=`, as it appears IN THE ADDRESS BAR.
 *
 * ⚑ `URLSearchParams.toString()` percent-encodes the comma, so the URL reads `open=access%2Cplans`
 * even though D7a's example writes `?open=users,access`. The two are the same URL — `%2C` decodes
 * to `,` — but an assertion matching a literal comma silently never matches, which is how this was
 * first written and how CI caught it. Accept either, rather than hand-rolling the encoding in
 * `serialiseOpen` just to make a test read nicely.
 */
const SEP = '(?:,|%2C)'

const UPLOAD = 'Upload lesson plans, presentations and documents'
const COMPUTER_NOTE = 'To change this, open Manage on a computer.'

/**
 * Every heading on Manage and the boxes directly under it, in page order (issue 1142). Two boxes come and
 * go with other specs' data in the shared database, so they are checked apart: Waiting for you, always
 * first under People, and Replaced plans and presentations, always last under Lesson Materials.
 */
async function expectLayout(page: Page, expected: [heading: string, boxes: string[]][]) {
  await expect(page.locator('.lp-manage__section').first()).toBeVisible()
  const layout = await page
    .locator('.lp-manage__section')
    .evaluateAll((sections) =>
      sections.map((section): [string, string[]] => [
        section.querySelector(':scope > h2')!.textContent!,
        [...section.querySelectorAll(':scope > .lp-accordion > h3')].map((box) => box.textContent!),
      ]),
    )
  const shown = layout.map(([heading, boxes]): [string, string[]] => [
    heading,
    boxes.filter(
      (title, i) =>
        !(heading === 'People' && i === 0 && /^Waiting for you \(\d+\)$/.test(title)) &&
        !(
          heading === 'Lesson Materials' &&
          i === boxes.length - 1 &&
          title === 'Replaced plans and presentations'
        ),
    ),
  ])
  expect(shown).toEqual(expected)
  // No box is outside a heading.
  await expect(page.locator('.lp-manage > .lp-accordion')).toHaveCount(0)
}

test.describe('Manage page', () => {
  test('Site Administrator: all five headings and their boxes, in order', async ({ page }) => {
    await loginAs(page, 'siteAdmin')
    await page.goto(`${BASE}/manage`)
    await expectLayout(page, [
      ['People', ['People', 'Add people', 'Roles & Access']],
      [
        'Lesson Materials',
        [UPLOAD, 'Lesson plans', 'Presentations', 'Clean up documents', 'Recently deleted'],
      ],
      ['School', ['School name and features', 'Subjects and grades', 'Term dates']],
      ['Reports', ['Usage']],
      ['Server', ['Installation status', 'Backups', 'Update Content Manager']],
    ])
  })

  test('Subject Administrator: People, Lesson Materials and Reports only', async ({ page }) => {
    await loginAs(page, 'subjectAdmin')
    await page.goto(`${BASE}/manage`)
    await expectLayout(page, [
      ['People', ['Roles & Access']],
      [
        'Lesson Materials',
        [UPLOAD, 'Lesson plans', 'Presentations', 'Clean up documents', 'Recently deleted'],
      ],
      ['Reports', ['Usage']],
    ])
  })

  test('Teacher with editing access: Lesson Materials only', async ({ page }) => {
    await loginAs(page, 'editor')
    await page.goto(`${BASE}/manage`)
    await expectLayout(page, [
      ['Lesson Materials', ['Lesson plans', 'Presentations', 'Recently deleted']],
    ])
  })

  test('Waiting for you is open on arrival and carries the count', async ({ page }) => {
    const waiting = await createUserVerified(fx.payload, {
      name: `${MARK}Waiting on arrival`,
      email: `${MARK}waiting-on-arrival@example.com`.toLowerCase(),
      password: fx.password,
      _verified: false,
    })
    try {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage`)
      const title = page.getByRole('button', { name: /^Waiting for you \([1-9]\d*\)$/ })
      await expect(title).toHaveAttribute('aria-expanded', 'true')
      const queue = page.getByRole('region', { name: 'Waiting for you', exact: true })
      await expect(queue.getByRole('listitem').filter({ hasText: waiting.email })).toBeVisible()
    } finally {
      await deleteUserFixture(fx.payload, waiting.id)
    }
  })

  test('at 360px the computer-only sections are read-only and the others keep their controls', async ({
    page,
  }) => {
    await loginAs(page, 'siteAdmin')
    await page.setViewportSize({ width: 360, height: 800 })
    const noSideScroll = () =>
      expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(360)

    await page.goto(
      `${BASE}/manage?open=other-files.unlinked,other-files.duplicates,other-files.find`,
    )
    const cleanup = await panelRegion(page, 'Clean up documents')
    await expect(cleanup.getByText(COMPUTER_NOTE, { exact: true })).toBeVisible()
    await expect(cleanup.getByText('Loading…')).toHaveCount(0)
    // The only buttons are the ones that open and close the three lists.
    await expect(cleanup.locator('button:visible:not([aria-expanded])')).toHaveCount(0)
    await expect(cleanup.locator('input:visible, select:visible')).toHaveCount(0)
    await noSideScroll()

    await page.goto(`${BASE}/manage?open=users.accounts`)
    const person = await openUser(page, fx.users.editor.email)
    const access = person.locator('.lp-users__access')
    await expect(access.getByText(COMPUTER_NOTE, { exact: true })).toBeVisible()
    await expect(access.locator('input:visible, select:visible, button:visible')).toHaveCount(0)
    await expect(access.getByText('Edit', { exact: true })).toBeVisible()
    // The rest of the person's row still works on a phone.
    await expect(person.getByRole('button', { name: 'Make a password reset' })).toBeEnabled()
    await noSideScroll()

    await page.goto(`${BASE}/manage?open=users.import-teachers,upload,usage,system.features`)
    await expect(
      (await panelRegion(page, 'Add people')).getByLabel('First name').first(),
    ).toBeVisible()
    await expect(
      (await panelRegion(page, UPLOAD)).getByRole('button', { name: 'Upload and review' }),
    ).toBeVisible()
    await expect(
      (await panelRegion(page, 'School name and features')).getByRole('button', {
        name: 'Save changes',
        exact: true,
      }),
    ).toBeVisible()
    await noSideScroll()
  })

  test('at 360px Clean up documents lists every document, whatever was searched for before', async ({
    page,
  }) => {
    const documents: CleanupDocument[] = Array.from({ length: 41 }, (_, i) => ({
      id: i + 1,
      title: `Worksheet ${i + 1}.pdf`,
      filename: `worksheet-${i + 1}.pdf`,
      kind: 'student-materials',
      planId: 1,
      substrand: 'Cell Structure',
      gradeId: 1,
      grade: 'Biology Grade 10',
      lesson: 1,
      unlinked: false,
      uploaded: '2026-12-01T00:00:00.000Z',
      size: 1000,
    }))
    await page.route(/\/api\/manage\/document-cleanup\?view=find$/, (route) =>
      route.fulfill({ json: { rows: documents } }),
    )
    await loginAs(page, 'siteAdmin')
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${BASE}/manage?open=other-files`)
    await openPanel(page, 'Find and delete a document')
    const find = await panelRegion(page, 'Find and delete a document')
    await expect(find.getByText('Page 1 of 3 · 41 files')).toBeVisible()
    await find.getByRole('searchbox').fill('no document has this name')
    await expect(find.getByText('No documents match.')).toBeVisible()

    await page.setViewportSize({ width: 360, height: 800 })
    await expect(find.getByRole('listitem')).toHaveCount(documents.length)
    await expect(find.locator('button:visible, input:visible, select:visible')).toHaveCount(0)
  })

  test('at 360px the lesson plan editor says to use a computer', async ({ page }) => {
    await loginAs(page, 'editor')
    const note = page.getByText('To edit this lesson plan, open this page on a computer.', {
      exact: true,
    })
    await page.setViewportSize({ width: 360, height: 800 })
    await page.goto(`${BASE}/admin/collections/lesson-bundle-versions/${candidateVersionId}`)
    await expect(note).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(note).toBeHidden()
  })

  for (const destination of ['/manage', '/manage?open=users.access']) {
    test(`signs in and returns to ${destination}`, async ({ page }) => {
      await loginAsRole(page, fx, 'siteAdmin')
      await page.context().clearCookies()
      await page.goto(`${BASE}${destination}`)
      await expect(page).toHaveURL(/\/login(?:\?|$)/)
      await page.locator('input[type="email"]').fill(fx.users.siteAdmin.email)
      await page.locator('input[type="password"]').fill(fx.password)
      await page.getByRole('button', { name: 'Content Manager', exact: true }).click()
      // The page writes its open boxes to the address once it is running, so only the path is exact.
      await expect(page).toHaveURL((url) => url.pathname === '/manage')
      await expect(page.getByRole('heading', { name: 'Manage', level: 1 })).toBeVisible()
      if (destination.includes('users.access')) {
        await expect(
          page.getByRole('button', { name: 'Roles & Access', exact: true }),
        ).toHaveAttribute('aria-expanded', 'true')
      }
    })
  }

  test('offers to stay signed in, then clears the screen when the sign-in ends', async ({
    page,
  }) => {
    await loginAs(page, 'siteAdmin')
    await page.clock.install()
    await page.goto(`${BASE}/manage`)
    await openPanel(page, 'Usage')
    await page.clock.fastForward('01:59:20')
    const reminder = page.getByRole('dialog', { name: 'Are you still there?' })
    await expect(reminder).toBeVisible()
    await reminder.getByRole('button', { name: 'Stay signed in' }).click()
    await expect(reminder).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Manage', level: 1 })).toBeVisible()
    // The renewed sign-in then ends without anyone there.
    await page.context().clearCookies()
    await page.clock.fastForward('02:01:00')
    await expect(page).toHaveURL(/\/login\?next=%2Fmanage/)
  })

  test.beforeAll(async () => {
    fx = await setupRoleFixture()
    const sg = fx.subjectGrade.id
    // A pointerless plan (Repair section) and a throwaway the delete test consumes.
    await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: POINTERLESS_TITLE, subjectGrade: sg },
      overrideAccess: true,
    })
    await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: DELETABLE_TITLE, subjectGrade: sg },
      overrideAccess: true,
    })
    // Owned by the accordion state-preservation test alone — see the ⚑ on STATE_PLAN.
    await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: STATE_PLAN, subjectGrade: sg },
      overrideAccess: true,
    })
    // A genuine non-Official CANDIDATE on the fixture plan (whose Official is still v1.0.0). Required
    // since 2026-08-04: the Delete individual versions section is hidden entirely for an administrator with
    // nothing to tidy, so without a real candidate this spec would assert a heading that correctly
    // does not exist. It also makes the spec finally test its own name — previously "sees candidates"
    // passed against an empty list showing only its empty state.
    const candidateContent = minimalBundleContent()
    const candidate = await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        lessonPlan: fx.plan.id,
        subjectGrade: sg,
        semver: '1.1.0',
        title: CANDIDATE_TITLE,
        // `author` is systemOnly at field level, which `overrideAccess: true` bypasses. Set here so the
        // row has a name to resolve — that is what proves the `authors` lookup (see the display test).
        author: fx.users.editor.id,
        ...candidateContent,
        // Pins the imported-title case from the real editor: RowLabel supplies "Section 1", while
        // the stored title already begins with the same prefix. The rendered label must contain it once.
        finalExplanation: {
          sections: [{ title: 'Section 1 — The Foundation', prompt: 'Explain the fixture.' }],
        },
        summaryTable: {
          lessons: [
            {
              number: 1,
              title: 'The Foundation',
              observed: 'Observed the fixture.',
              learned: 'Learned the fixture.',
              explained: 'Explained the fixture.',
            },
          ],
        },
      } as never,
      overrideAccess: true,
    })
    candidateVersionId = candidate.id

    // Two plans in ONE strand (77), each with an Official version carrying the curriculum coordinates
    // the delete panel groups by — plan, version, then the Official pointer, in ingest order.
    for (const [i, title] of [GROUP_PLAN_A, GROUP_PLAN_B].entries()) {
      const p = await fx.payload.create({
        collection: 'lesson-plans',
        data: { title, subjectGrade: sg },
        overrideAccess: true,
      })
      const content = minimalBundleContent()
      const v = await fx.payload.create({
        collection: 'lesson-bundle-versions',
        data: {
          lessonPlan: p.id,
          subjectGrade: sg,
          semver: '1.0.0',
          title,
          ...content,
          // `substrand_name` is what the row DISPLAYS (lessonDisplayName prefers it over the title),
          // so the checkbox's "Select <name>" label is this title.
          meta: { ...content.meta, substrand_id: `77.${i + 1}`, substrand_name: title },
          unit: { strand: `Strand 77.0: Group Delete` },
        } as never,
        overrideAccess: true,
      })
      await fx.payload.update({
        collection: 'lesson-plans',
        id: p.id,
        data: { officialVersion: v.id },
        overrideAccess: true,
      })
    }

    // Dedicated Users-panel accounts. Keep them separate from the role fixture: the UI test mutates
    // authorization state deliberately, and no later assertion should inherit that state by accident.
    await createUserVerified(fx.payload, {
      name: MANAGE_USER_NAME,
      email: MANAGE_USER_EMAIL,
      password: fx.password,
      assignments: [{ subjectGrade: fx.subjectGrade.id, role: 'editor' }],
    })
    await createUserVerified(fx.payload, {
      name: UNVERIFIED_USER_NAME,
      email: UNVERIFIED_USER_EMAIL,
      password: fx.password,
      _verified: false,
    })
    await createUserVerified(fx.payload, {
      name: DELETE_USER_NAME,
      email: DELETE_USER_EMAIL,
      password: fx.password,
    })
  })

  test.afterAll(async () => {
    await fx?.teardown()
  })

  test('a Teacher with editing access sees only their saved versions, inside Lesson plans', async ({
    page,
  }, testInfo) => {
    await loginAs(page, 'editor')
    await page.goto(`${BASE}/manage`)
    // ⚑ A "Lesson plans" box renders around their panels (`plans.mine`, `plans.drafts`), and
    // `initialOpen`'s first-child rule opens the box AND Your saved versions — VISIBLE on arrival rather
    // than behind a click — while Your drafts stays closed (operator decisions 2026-10-22). That
    // property is what makes nesting acceptable for this role; assert it, do not assume it.
    await expect(page.getByRole('heading', { name: 'Lesson plans', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Your saved versions (1)' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    await expect(page.getByRole('button', { name: /^Your drafts/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    await expect(
      page.getByRole('button', { name: 'Recently deleted', exact: true }),
    ).toHaveAttribute('aria-expanded', 'false')
    // The named return path to their own work — the half of the role split the Subject Admin test
    // below asserts the other side of. And Delete: the projection must carry `author`, or a teacher's
    // own version would offer no Delete (Codex review of the plan, P2).
    await expect(page.getByRole('link', { name: 'Continue editing' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeVisible()
    // Cleanup is for administrators.
    await expect(page.getByRole('heading', { name: 'Clean up documents' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Delete individual versions' })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('teacher-landing.png'), fullPage: true })
    await expect(page.getByRole('heading', { name: 'Roles & Access' })).toHaveCount(0)
    await expect(
      page.getByRole('button', {
        name: 'Upload lesson plans, presentations and documents',
        exact: true,
      }),
    ).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Delete a plan (all versions)' })).toHaveCount(0)
  })

  test('Subject Admin sees candidates + Editing access, no Site-Admin panels', async ({ page }) => {
    await loginAs(page, 'subjectAdmin')
    await page.goto(`${BASE}/manage`)
    // ⚑ THE PARENT MUST BE OPENED FIRST. With several boxes nothing
    // auto-expands, and `plans.versions` sits inside a closed `[hidden]` panel — out of the
    // accessibility tree, so `getByRole` cannot see it until the parent opens.
    await openPanel(page, 'Lesson plans')
    // Their own work first, the same sections a teacher gets (operator decision 2026-10-22), then the
    // administrative queue.
    await expect(
      (await panelRegion(page, 'Lesson plans')).locator('.lp-accordion__trigger'),
    ).toHaveText(['Your saved versions', 'Your drafts', 'Delete individual versions'])
    await openPanel(page, 'Delete individual versions')
    // The seeded non-Official candidate is actually LISTED — the heading alone used to pass against
    // an empty list. Selector note: `.lp-manage__row` alone would ALSO match the editors widget's
    // rows, which reuse it (`--tight`); `.lp-manage__row-main` is the candidate row's own structure.
    // A bare count is safe despite a shared DB: a Subject Admin only sees candidates in their own
    // subject-grade, and this run's subject-grade is freshly MARK-seeded.
    await expect(page.locator('.lp-manage__row:has(.lp-manage__row-main)')).toHaveCount(1)
    const compare = page.getByRole('link', {
      name: 'Compare to Official, opens in a new tab',
    })
    await expect(compare).toHaveAttribute(
      'href',
      `/lessons/${fx.plan.id}/compare?from=${fx.version.id}&to=${candidateVersionId}`,
    )
    await expect(compare).toHaveAttribute('target', '_blank')
    await expect(compare).toHaveAttribute('rel', 'noopener noreferrer')
    // ⚑ AND NO "Continue editing". This list is other people's unfinished work under a "Candidate
    // versions" title — a cleanup queue, the same as the Site Administrator's. #306 gated the button
    // on `siteAdmin`, which left this role the only one offered a resume action on a queue it is
    // tidying; the gate is `isAdmin`. The title link remains for exceptional inspection.
    await expect(page.getByRole('link', { name: 'Continue editing' })).toHaveCount(0)
    // The People heading shows because they have Roles & Access under it; the People box itself is
    // Site-Admin-only and is not rendered at all.
    await expect(page.getByRole('heading', { name: 'People', exact: true, level: 2 })).toBeVisible()
    await expect(page.getByRole('button', { name: 'People', exact: true })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Roles & Access' })).toBeVisible()
    await expect(
      page.getByRole('button', {
        name: 'Upload lesson plans, presentations and documents',
        exact: true,
      }),
    ).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('heading', { name: 'Presentations', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Delete a plan (all versions)' })).toHaveCount(0)
    // ⚑ THE PAIR IS THE AUTHORIZATION STATEMENT: the box renders because they can see something in it
    // (their candidates), and the two Site-Admin operations above are absent. `exact` because
    // Playwright's role-name match is a case-insensitive SUBSTRING by default, so a bare
    // 'Lesson plans' would also match "Upload lesson plans".
    await expect(page.getByRole('heading', { name: 'Lesson plans', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Subjects', exact: true })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Subject grades', exact: true })).toHaveCount(0)
  })

  for (const [role, label] of [
    ['editor', 'a teacher with editing access'],
    ['subjectAdmin', 'a subject-grade administrator'],
    ['siteAdmin', 'a Site administrator'],
  ] as const) {
    test(`${label} sees Presentations when they have no presentation work`, async ({ page }) => {
      await loginAs(page, role)
      await page.goto(`${BASE}/manage?open=presentations.mine,presentations.drafts`)
      const presentations = await panelRegion(page, 'Presentations')
      const personalHeadings = ['Your saved versions', 'Your drafts']
      await expect(presentations.locator(':scope > .lp-accordion > h4 button')).toHaveText(
        role === 'siteAdmin'
          ? [...personalHeadings, 'Delete a presentation (all versions)']
          : personalHeadings,
      )
      await expect(await panelRegion(page, 'Your saved versions')).toContainText(
        'You have no saved versions yet. Open a presentation, choose Edit, then save your changes.',
      )
      await expect(await panelRegion(page, 'Your drafts')).toContainText('You have no drafts.')
      if (role === 'siteAdmin') {
        await openPanel(page, 'Delete a presentation (all versions)')
        await expect(await panelRegion(page, 'Delete a presentation (all versions)')).toContainText(
          'This removes their saved versions and drafts.',
        )
      }
    })
  }

  /**
   * Issue 756: Your saved versions and Your drafts show to everyone who reaches Manage, because only
   * people who can edit reach it. A Teacher without editing access never sees them, nor an empty
   * Lesson plans or Presentations section: a deep link to the panel lands on Lessons instead. That
   * holds with a saved version left over from editing access since removed (owner decision
   * 2026-12-12: such a Teacher does not get Manage back).
   */
  for (const withSavedVersion of [false, true]) {
    test(`a Teacher without editing access ${withSavedVersion ? 'but with a saved version ' : ''}is sent from Manage to Lessons`, async ({
      page,
    }) => {
      const saved = withSavedVersion
        ? await createVersionFixture(fx.payload, {
            planId: fx.plan.id,
            subjectGradeId: fx.subjectGrade.id,
            semver: '7.5.6',
            authorId: fx.users.teacher.id,
            title: 'Version from removed editing access',
          })
        : null
      try {
        await loginAs(page, 'teacher')
        for (const open of ['plans,plans.mine', 'presentations,presentations.drafts']) {
          await page.goto(`${BASE}/manage?open=${open}`)
          await expect(page).toHaveURL(`${BASE}/`)
          await expect(page.getByRole('button', { name: /^Your saved versions/ })).toHaveCount(0)
          await expect(page.getByRole('button', { name: /^Your drafts/ })).toHaveCount(0)
          await expect(page.getByRole('heading', { name: 'Manage', exact: true })).toHaveCount(0)
        }
      } finally {
        if (saved) {
          await fx.payload.delete({
            collection: 'lesson-bundle-versions',
            id: saved.id,
            overrideAccess: true,
          })
        }
      }
    })
  }

  /**
   * Proposal B (operator decisions 2026-10-22): every role's own versions and drafts inside Lesson
   * plans. The browser cases Codex asked for on the plan: real links and actions per scope, the
   * refresh after Delete, deep links / reload / Back-Forward, the teacher's retired bookmark, and
   * other people's work never reaching rows or counts.
   *
   * One dedicated account, `scoped`: administers B, edits A, and has lost C, where it previously
   * saved the Official and a working version. A, B and C hang off their own subject and are
   * removed in `afterAll`: versions there would join other administrators' cleanup queues and the
   * account would join the fixture's Roles & Access group, both of which other tests here count.
   */
  test.describe('Your saved versions and Your drafts', () => {
    const { startFor, captureFor } = recoveryHarness(() => fx)
    let scoped: User
    let ordinaryA: LessonBundleVersion
    let officialB: LessonBundleVersion
    let officialC: LessonBundleVersion
    let planA: number
    let sgA: number
    let planB: number
    let semverSeq = 0

    const saveAs = (authorId: number, planId: number, subjectGradeId: number, semver: string) =>
      createVersionFixture(fx.payload, { planId, subjectGradeId, semver, authorId })

    /** A real draft by `userId`, taken through the kernel the endpoints use. */
    const keepDraft = async (versionId: number, userId: number) => {
      const t0 = await startFor(versionId, { userId })
      const res = await captureFor(versionId, t0.generation, t0.revision, formDoc(MARK), userId)
      expect(res.ok, 'fixture: the draft must land').toBe(true)
    }

    const loginScoped = (page: Page) => loginUser(page, fx, scoped)

    test.beforeAll(async () => {
      const subject = await fx.payload.create({
        collection: 'subjects',
        data: { name: `${MARK}Chemistry` },
        overrideAccess: true,
      })
      const sg = async (grade: number) =>
        (
          await fx.payload.create({
            collection: 'subject-grades',
            data: { subject: subject.id, grade },
            overrideAccess: true,
          })
        ).id
      sgA = await sg(9)
      const sgB = await sg(10)
      const sgC = await sg(11)
      const plan = async (sgId: number, name: string) =>
        (
          await fx.payload.create({
            collection: 'lesson-plans',
            data: { title: `${MARK}${name}`, subjectGrade: sgId },
            overrideAccess: true,
          })
        ).id
      planA = await plan(sgA, 'Scoped Plan A')
      planB = await plan(sgB, 'Scoped Plan B')
      const planC = await plan(sgC, 'Scoped Plan C')
      scoped = await createUserVerified(fx.payload, {
        name: `${MARK}Scoped Administrator`,
        email: `${MARK.toLowerCase()}scoped_admin@example.com`,
        password: fx.password,
        assignments: [
          { subjectGrade: sgB, role: 'subjectAdmin' },
          { subjectGrade: sgA, role: 'editor' },
        ],
      })
      // A's uploaded 1.0.0 (no author) is its Official, so A's own versions have a baseline to compare.
      const uploadedA = await createVersionFixture(fx.payload, {
        planId: planA,
        subjectGradeId: sgA,
        semver: '1.0.0',
      })
      await fx.payload.update({
        collection: 'lesson-plans',
        id: planA,
        data: { officialVersion: uploadedA.id },
        overrideAccess: true,
      })
      ordinaryA = await saveAs(scoped.id, planA, sgA, '1.5.1')
      officialB = await saveAs(scoped.id, planB, sgB, '2.0.0')
      await fx.payload.update({
        collection: 'lesson-plans',
        id: planB,
        data: { officialVersion: officialB.id },
        overrideAccess: true,
      })
      officialC = await saveAs(scoped.id, planC, sgC, '3.0.0')
      await saveAs(scoped.id, planC, sgC, '3.0.1')
      await fx.payload.update({
        collection: 'lesson-plans',
        id: planC,
        data: { officialVersion: officialC.id },
        overrideAccess: true,
      })
      // Someone else's draft on `scoped`'s own version: it must not reach `scoped`'s count or rows.
      await keepDraft(ordinaryA.id, fx.users.editor.id)
    })

    test.afterAll(async () => {
      // The plans (and with them their versions and drafts) and the account; the subject goes with
      // the fixture's teardown. Officials first, so the Official-not-deletable guard lets them go.
      const plans = { title: { like: `${MARK}Scoped Plan` } }
      const { docs } = await fx.payload.find({
        collection: 'lesson-plans',
        where: plans,
        depth: 0,
        pagination: false,
        overrideAccess: true,
      })
      for (const p of docs) {
        await fx.payload.update({
          collection: 'lesson-plans',
          id: p.id,
          data: { officialVersion: null },
          overrideAccess: true,
        })
      }
      await fx.payload.delete({ collection: 'lesson-plans', where: plans, overrideAccess: true })
      if (scoped) await deleteUserFixture(fx.payload, scoped.id)
    })

    test('an administrator’s own work comes first, and each row offers only what it allows', async ({
      page,
    }, testInfo) => {
      await loginScoped(page)
      await page.goto(`${BASE}/manage`)
      // Several boxes, so these do not open on arrival (operator decision 2026-10-22, Q7).
      for (const name of ['Roles & Access', 'Lesson plans']) {
        await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute(
          'aria-expanded',
          'false',
        )
      }
      await openPanel(page, 'Lesson plans')
      await expect(
        (await panelRegion(page, 'Lesson plans')).locator('.lp-accordion__trigger'),
      ).toHaveText(['Your saved versions (3)', 'Your drafts', 'Delete individual versions'])

      await openPanel(page, 'Your saved versions (3)')
      const mine = await panelRegion(page, 'Your saved versions')
      // Their three, and not the editor's candidate in the same subject-grade.
      await expect(mine.locator('li')).toHaveCount(3)
      await expect(mine).not.toContainText('Version 1.1.0')
      const row = (semver: string) => mine.locator('li', { hasText: `Version ${semver}` })
      const base = '/admin/collections/lesson-bundle-versions'

      // A: edits there and wrote it — every action, with edit intent.
      await expect(row('1.5.1').locator('.lp-manage__link')).toHaveAttribute(
        'href',
        `${base}/${ordinaryA.id}?edit=1`,
      )
      await expect(row('1.5.1').getByRole('button', { name: 'Delete' })).toBeVisible()
      await expect(row('1.5.1').getByRole('link', { name: /Compare to Official/ })).toBeVisible()

      // B: their own Official — marked, editable, never deletable, nothing to compare against.
      await expect(row('2.0.0')).toContainText('Version 2.0.0 · Official')
      await expect(row('2.0.0').getByRole('link', { name: 'Continue editing' })).toHaveAttribute(
        'href',
        `${base}/${officialB.id}?edit=1`,
      )
      await expect(row('2.0.0').getByRole('button', { name: 'Delete' })).toHaveCount(0)
      await expect(row('2.0.0').getByRole('link', { name: /Compare to Official/ })).toHaveCount(0)

      // C: access lost — only their Official remains readable, with no edit or compare actions.
      await expect(row('3.0.1')).toHaveCount(0)
      await expect(row('3.0.0')).toContainText('Version 3.0.0 · Official')
      await expect(row('3.0.0').locator('.lp-manage__link')).toHaveAttribute(
        'href',
        `${base}/${officialC.id}`,
      )
      await expect(row('3.0.0').getByRole('link', { name: 'Continue editing' })).toHaveCount(0)
      await expect(row('3.0.0').getByRole('button', { name: 'Delete' })).toHaveCount(0)
      await expect(row('3.0.0').getByRole('link', { name: /Compare to Official/ })).toHaveCount(0)

      // The editor's draft on A is theirs alone: no count here, and the empty state.
      await openPanel(page, 'Your drafts')
      await expect(await panelRegion(page, 'Your drafts')).toContainText('You have no drafts.')
      await page.screenshot({
        path: testInfo.outputPath('scoped-admin-lesson-plans.png'),
        fullPage: true,
      })
    })

    test('deleting from Your saved versions refreshes both lists, the count, and the draft on it', async ({
      page,
    }) => {
      const doomed = await saveAs(scoped.id, planA, sgA, `1.6.${++semverSeq}`)
      await keepDraft(doomed.id, scoped.id)
      await loginScoped(page)
      await page.goto(`${BASE}/manage?open=plans,plans.mine,plans.drafts,plans.versions`)
      await expect(page.getByRole('button', { name: 'Your saved versions (4)' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Your drafts (1)' })).toBeVisible()
      const queue = await panelRegion(page, 'Delete individual versions')
      await expect(queue).toContainText(`Version ${doomed.semver}`)

      // The confirmation (with its draft warning) is the browser's own, and stays so (decided).
      page.once('dialog', (d) => void d.accept())
      const mine = await panelRegion(page, 'Your saved versions')
      await mine
        .locator('li', { hasText: `Version ${doomed.semver}` })
        .getByRole('button', { name: 'Delete' })
        .click()

      await expect(page.getByRole('button', { name: 'Your saved versions (3)' })).toBeVisible()
      await expect(queue).not.toContainText(`Version ${doomed.semver}`)
      // The draft went with its version (the existing cascade): the count and the row are gone.
      await expect(page.getByRole('button', { name: 'Your drafts', exact: true })).toBeVisible()
      await expect(await panelRegion(page, 'Your drafts')).toContainText('You have no drafts.')
    })

    test('deep links, reload, Back/Forward, and a teacher’s old plans.versions bookmark', async ({
      page,
    }) => {
      await loginAs(page, 'editor')
      const expanded = async (name: RegExp, value: 'true' | 'false') =>
        expect(page.getByRole('button', { name })).toHaveAttribute('aria-expanded', value)

      await page.goto(`${BASE}/manage?open=plans,plans.drafts`)
      await expanded(/^Your drafts/, 'true')
      await expanded(/^Your saved versions/, 'false')
      await page.reload()
      await expanded(/^Your drafts/, 'true')
      await expanded(/^Your saved versions/, 'false')

      await page.goto(`${BASE}/manage?open=plans,plans.mine`)
      await expanded(/^Your saved versions/, 'true')
      await expanded(/^Your drafts/, 'false')
      await page.goBack()
      await expanded(/^Your drafts/, 'true')
      await expanded(/^Your saved versions/, 'false')
      await page.goForward()
      await expanded(/^Your saved versions/, 'true')

      // `plans.versions` is administrators' only now; a teacher's saved versions moved to `plans.mine`
      // and their old bookmark follows them. Both forms: the canonical one the old accordion wrote
      // (`plans,plans.versions` — the one that matters, Codex review of #434) and the short one. The
      // URL is rewritten to what the page shows and stops advertising the old id.
      for (const open of ['plans%2Cplans.versions', 'plans.versions']) {
        await page.goto(`${BASE}/manage?open=${open}`)
        await expanded(/^Your saved versions/, 'true')
        await expanded(/^Your drafts/, 'false')
        await expect(page).toHaveURL(/[?&]open=plans%2Cplans\.mine(&|$)/)
      }
    })
  })

  test('retired collection views redirect to Manage', async ({ page }) => {
    await loginAs(page, 'siteAdmin')
    // Someone waiting for approval opens Waiting for you, which the page adds to the address.
    const manage = (url: URL) => url.pathname === '/manage'
    await page.goto(`${BASE}/admin/collections/lesson-plans`)
    await expect(page).toHaveURL(manage)
    await page.goto(`${BASE}/admin/collections/lesson-bundle-versions`)
    await expect(page).toHaveURL(manage)
    await page.goto(`${BASE}/admin/collections/users`)
    // The page mirrors its open boxes back to the address, so match where the URL comes to rest.
    await expect(page).toHaveURL(new RegExp(`${BASE}/manage\\?open=users\\.accounts$`))
    for (const id of ['create', fx.users.teacher.id]) {
      await page.goto(`${BASE}/admin/collections/users/${id}`)
      await expect(page).toHaveURL(new RegExp(`${BASE}/manage\\?open=users\\.accounts$`))
    }
    // Both taxonomy tables land on the ONE unified panel (2026-10-16, `9ebc844`): `curriculum` is
    // now a leaf, so there is no child id to open beside it.
    await page.goto(`${BASE}/admin/collections/subjects`)
    await expect(page).toHaveURL(new RegExp(`${BASE}/manage\\?open=curriculum$`))
    await page.goto(`${BASE}/admin/collections/subject-grades`)
    await expect(page).toHaveURL(new RegExp(`${BASE}/manage\\?open=curriculum$`))
  })

  test('/admin opens Manage at the same sections, and the account page goes to the lessons', async ({
    page,
  }) => {
    await loginAs(page, 'siteAdmin')
    await page.goto(`${BASE}/admin`)
    await expect(page).toHaveURL((url) => url.pathname === '/manage')
    await page.goto(`${BASE}/admin?open=system`)
    // The old System box's first box; the page then writes that box's own id to the address.
    await expect(page).toHaveURL(/\/manage\?open=system\.features$/)
    await expect(
      page.getByRole('button', { name: 'School name and features', exact: true }),
    ).toHaveAttribute('aria-expanded', 'true')
    // Your own display name is changed from the avatar menu (tested below).
    await page.goto(`${BASE}/admin/account`)
    await expect(page).toHaveURL(`${BASE}/`)
  })

  test('a Teacher without editing access is sent to the lessons', async ({ page }) => {
    await loginAs(page, 'teacher')
    for (const address of ['/manage?open=users', '/admin']) {
      await page.goto(`${BASE}${address}`)
      await expect(page).toHaveURL(`${BASE}/`)
    }
  })

  test('Site Admin: Set an Official version lists plans missing an Official version; full panel set present', async ({
    page,
  }) => {
    await loginAs(page, 'siteAdmin')
    await page.goto(`${BASE}/manage`)
    // The "Lesson plans" section is a top-level panel, so its HEADING is visible while collapsed;
    // its nested panels live inside the hidden body and appear once it is opened.
    await expect(page.getByRole('heading', { name: 'Lesson plans', exact: true })).toBeVisible()
    await expect(
      page.getByRole('button', {
        name: 'Upload lesson plans, presentations and documents',
        exact: true,
      }),
    ).toHaveAttribute('aria-expanded', 'false')
    await openPanel(page, 'Lesson plans')
    await expect(page.getByRole('heading', { name: 'Delete a plan (all versions)' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Set an Official version' })).toBeVisible()
    await openPanel(page, 'Presentations')
    await expect(
      page.getByRole('heading', { name: 'Delete a presentation (all versions)' }),
    ).toBeVisible()
    const lessonPlansPanel = await panelRegion(page, 'Lesson plans')
    // Query the direct child headers so controls inside an expanded operation don't affect ordering.
    // The Site Administrator's own work first, like every role's (Proposal B, 2026-10-22). No counts:
    // this fixture's Site Administrator has saved no versions and kept no drafts.
    await expect(lessonPlansPanel.locator(':scope > .lp-accordion > h4 button')).toHaveText([
      'Your saved versions',
      'Your drafts',
      'Delete a plan (all versions)',
      'Delete individual versions',
      'Set an Official version',
    ])
    await expect(page.locator('.lp-accordion .lp-accordion .lp-accordion')).toHaveCount(0)
    await test.info().attach('manage-headings', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    })
    await openPanel(page, 'Set an Official version')
    await expect(page.locator('.lp-manage__list a', { hasText: POINTERLESS_TITLE })).toBeVisible()

    // Every section, at both levels, is the lesson page's outlined box (issue 1116). Asserted on EVERY
    // one, not one, because the defect it guards (a box that loses its outline or bar) is per box. The
    // bar is the same grey open or closed, driven off nothing but the shared class.
    const boxes = page.locator('.lp-manage .lp-accordion:visible')
    const count = await boxes.count()
    expect(count).toBeGreaterThan(10)
    for (let i = 0; i < count; i++) {
      await expect(boxes.nth(i)).toHaveCSS('border-top-width', '1px')
      await expect(boxes.nth(i)).toHaveCSS('border-bottom-width', '1px')
      await expect(boxes.nth(i)).toHaveCSS('border-radius', '6px')
      const bar = boxes.nth(i).locator(':scope > .lp-accordion__heading > button')
      await expect(bar).toHaveCSS('background-color', 'rgb(246, 247, 248)')
      await expect(bar).toHaveCSS('text-decoration-line', 'none')
    }
    // 12px between one box and the next.
    const [users, subjects] = await Promise.all(
      [0, 1].map((i) => page.locator('.lp-manage__section > .lp-accordion').nth(i).boundingBox()),
    )
    expect(subjects!.y - (users!.y + users!.height)).toBeCloseTo(12, 0)
    // And a bordered list never closes with its own divider (that plus a section rule reads as a
    // table edge).
    //
    // ⚑ RE-ANCHORED IN PR 3. This read `.lp-admin-dash__actions li`, the "Curriculum & people" link
    // list, chosen because it was a flat <ul>; that panel became two real panels and the class is
    // gone.
    //
    // ⚑ AND A CORRECTION, because the first version of this note asserted the opposite: a `.last()`
    // matching nothing does NOT pass here. `toHaveCSS` resolves an element and times out when the
    // locator matches none, so the stale anchor would have failed LOUDLY — verified by running the
    // case rather than reasoning about it. It is `toHaveCount(0)` that passes on an empty locator; a
    // real rot risk, but not this assertion's. The re-anchor was needed, the alarming reason given
    // for it was wrong, and a wrong tooling fact in a comment this repo treats as canon is worse
    // than no comment.
    //
    // Unscoped by panel deliberately: `li:last-child { border-bottom: 0 }` belongs to the SHARED
    // `.lp-manage__list` idiom, and tying it to one consumer's namespace is what made the previous
    // anchor rot when that consumer went away.
    await expect(page.locator('.lp-manage__list li').last()).toHaveCSS('border-bottom-width', '0px')
  })

  // ⚑ INVARIANT, pinned deliberately BEFORE the depth-0 perf rewrite (2026-08-04): an Official version
  // is never offered as a candidate. The module contract is "no row is shown that the server would
  // refuse", and Officials are undeletable.
  //
  // Why it is worth its own test: the filter reads the POPULATED plan (`typeof v.lessonPlan ===
  // 'object'`) and fails OPEN when it is absent — `plan == null` returns true, i.e. KEEP. So dropping
  // that query to depth 0 without first building a plan→Official map would list every Official in the
  // corpus as deletable. Written against the depth-2 code it passes immediately; its job is to fail the
  // moment a naive depth change lands. Both fixture versions share a `substrand_name`, so the rows are
  // distinguished by the metadata line's semver, not the label.
  test('an Official version is never listed as a candidate', async ({ page }) => {
    await loginAs(page, 'siteAdmin')
    await page.goto(`${BASE}/manage`)
    // A Site Admin starts fully collapsed, so open the box before its children are in the tree. The
    // rows are read when the panel itself is opened (issue 958).
    await openPanel(page, 'Lesson plans')
    await openPanel(page, 'Delete individual versions')
    // This run's rows only — the fixture subject-grade's displayName carries the MARK.
    const meta = page.locator('.lp-manage__row-main .lp-manage__meta', { hasText: MARK })
    // fx seeds v1.0.0 as the plan's Official, and v1.1.0 as a non-Official candidate on that plan.
    await expect(meta.filter({ hasText: 'Version 1.1.0' })).toHaveCount(1)
    await expect(meta.filter({ hasText: 'Version 1.0.0' })).toHaveCount(0)
  })

  // The depth-0 rewrite (2026-08-04) resolves every display string through an explicit lookup instead of
  // relationship population. The exclusion paths are covered above; these two assertions cover the
  // remaining lookups, each of which would fail SILENTLY — a missing name renders '' or 'Unknown
  // author', which no other assertion notices.
  test('display lookups resolve: author name and the Official sub-strand name', async ({
    page,
  }) => {
    await loginAs(page, 'siteAdmin')
    await page.goto(`${BASE}/manage`)

    // `authors`: the candidate was seeded with the editor as author, whose name is `${MARK}editor`.
    // Site Admins see the author in the row's metadata line (showAuthor), so a broken lookup would
    // render "Unknown author" here. The rows are read when the panel is opened (issue 958).
    await openPanel(page, 'Lesson plans')
    await openPanel(page, 'Delete individual versions')
    await expect(
      page.locator('.lp-manage__row-main .lp-manage__meta', { hasText: 'Version 1.1.0' }),
    ).toContainText(`${MARK}editor`)

    // The Official lookup (`lib/deleteRows.ts`): a plan row's label comes from its OFFICIAL version's
    // `meta.substrand_name`, not from the plan's own title — `lessonDisplayName` prefers the sub-strand
    // name. fx.plan is titled `${MARK}Plan` while its Official's sub-strand is `${MARK}Sub-strand`, so
    // seeing the latter proves the lookup resolved rather than falling back to the title.
    await openDeletePanel(page)
    await openStrands(await panelRegion(page, 'Delete a plan (all versions)'))
    await expect(page.getByLabel(`Select ${MARK}Sub-strand`)).toBeVisible()
    await expect(page.getByLabel(`Select ${MARK}Plan`, { exact: true })).toHaveCount(0)
  })

  test('version editor shell: stripped chrome, Back to lesson, edit-intent unlock', async ({
    page,
  }) => {
    // Editor-shell smoke (Codex rounds 1–2: the chrome strip depends on pinned-Payload class names —
    // this catches an upstream class rename on upgrade). Opens the fixture's version with edit
    // intent as the teacher with editing access.
    await loginAs(page, 'editor')
    await page.goto(`${BASE}/admin/collections/lesson-bundle-versions/${candidateVersionId}?edit=1`)
    // Our control bar renders, with the shared page-level Back control at the far right. It uses the
    // same Next Link component and visual tokens as the frontend pages; crossing root layouts still
    // becomes a full navigation automatically.
    const back = page.locator('.lesson-controls__group--back a')
    await expect(back).toBeVisible()
    await expect(back).toHaveClass(/(^|\s)btn(\s|$)/)
    await expect(back).toHaveAttribute(
      'href',
      `/lessons/${fx.plan.id}?version=${candidateVersionId}`,
    )
    // Payload chrome is stripped on this page (CSS-hidden): nav sidebar + app-header/breadcrumbs.
    await expect(page.locator('.template-default .nav')).toBeHidden()
    await expect(page.locator('.app-header')).toBeHidden()
    // The native Save button stays hidden (our bar owns Save via save-as-new).
    await expect(page.locator('.doc-controls .form-submit')).toBeHidden()
    // Edit intent honoured: a prose textarea is editable for this Teacher's granted scope.
    await expect(page.locator('textarea').first()).toBeEditable()

    // Final Explanation is a real top-level disclosure now: compact on entry, but its existing jump
    // chip must open the disclosure itself (never a nested Section row) before scrolling to it.
    const finalExplanationPanel = page.locator(
      '#field-finalExplanation > .group-field__wrap > .render-fields > .collapsible-field > .collapsible',
    )
    await expect(finalExplanationPanel).toHaveClass(/collapsible--collapsed/)
    await page
      .locator('.lesson-controls__nav')
      .getByRole('button', { name: 'Final explanation', exact: true })
      .click()
    await expect(finalExplanationPanel).not.toHaveClass(/collapsible--collapsed/)
    await expect(page.getByText('Section 1 — The Foundation', { exact: true })).toBeVisible()
    await expect(
      page.getByText('Section 1 — Section 1 — The Foundation', { exact: true }),
    ).toHaveCount(0)

    // Summary Table follows the same outer-panel contract. Its jump chip opens that panel while the
    // individual lesson-summary rows remain their own collapsed disclosures inside it.
    const summaryTablePanel = page.locator(
      '#field-summaryTable > .group-field__wrap > .render-fields > .collapsible-field > .collapsible',
    )
    await expect(summaryTablePanel).toHaveClass(/collapsible--collapsed/)
    await page
      .locator('.lesson-controls__nav')
      .getByRole('button', { name: 'Summary table', exact: true })
      .click()
    await expect(summaryTablePanel).not.toHaveClass(/collapsible--collapsed/)
    await expect(page.getByText(/Lesson row 1 —/)).toBeVisible()

    /**
     * ⚑ AND BOTH ARE COMPACT AGAIN ON THE NEXT VISIT. This is the case `initCollapsed` alone cannot
     * hold and the reason `CollapseOnEntry` exists: expanding a panel writes `collapsed: false` into
     * the per-document preference, which Payload's `fetchInitialState` prefers over `initCollapsed`
     * forever after. Before the fix this reload came back with both panels open, while every array
     * row inside them was force-collapsed — two disclosures on one screen with opposite memory.
     *
     * It must be a RELOAD, not a re-navigation: the preference is written by the toggles above, so a
     * fresh document load is the only thing that reads it back.
     */
    await page.reload()
    await expect(finalExplanationPanel).toHaveClass(/collapsible--collapsed/)
    await expect(summaryTablePanel).toHaveClass(/collapsible--collapsed/)

    // The rule is "starts compact", not "stays compact" — reopening must still work for the rest of
    // the visit, or the entry default would have become a prohibition.
    await page
      .locator('.lesson-controls__nav')
      .getByRole('button', { name: 'Final explanation', exact: true })
      .click()
    await expect(finalExplanationPanel).not.toHaveClass(/collapsible--collapsed/)
  })

  // Searching flattens the tree and REMOVES the group checkboxes (2026-08-04). A group checkbox beside
  // filtered results would read ambiguously as "all 12 in this strand" or "the 2 you can see", so the
  // absence is the safety property, not a layout preference — hence an assertion rather than a comment.
  test('Delete panel: searching goes flat, drops group controls, keeps the scope', async ({
    page,
  }) => {
    await loginAs(page, 'siteAdmin')
    await page.goto(`${BASE}/manage`)
    await openDeletePanel(page)
    const sgLabel = `${fx.subject.name} · Grade 12`

    // Unfiltered: the curriculum tree, with a checkbox at each level. `exact` on the subject-grade
    // heading is required, not defensive: role-name matching is a SUBSTRING match by default, and every
    // strand heading beneath this one now ends in the subject-grade name (the visually-hidden
    // disambiguator), so a loose match resolves to the whole group and trips strict mode.
    await expect(page.getByRole('heading', { name: sgLabel, exact: true })).toBeVisible()
    await expect(sgPick(page, sgLabel)).toBeVisible()
    await expect(strandPick(page, GROUP_STRAND, `${fx.subject.name} · Grade 12`)).toBeVisible()
    // A plan with no Official version has no coordinates, so it groups under "Other" and stays
    // deletable — the Repair case must not vanish from the one panel that can clear it.
    // Strands start CLOSED (issue 1144): each is a row with its count, and its plans are not on the page.
    await expect(strandToggle(page, 'Other', sgLabel)).toHaveAttribute('aria-expanded', 'false')
    await expect(strandToggle(page, GROUP_STRAND, sgLabel)).toContainText('2 lesson plans')
    await expect(page.getByLabel(`Select ${POINTERLESS_TITLE}`)).toHaveCount(0)
    await openStrands(await panelRegion(page, 'Delete a plan (all versions)'))
    await expect(page.getByLabel(`Select ${POINTERLESS_TITLE}`)).toBeVisible()

    // Select a plan that the coming search will hide, so the notice below has something to report.
    await page.getByLabel(`Select ${GROUP_PLAN_B}`).check()

    await page.getByLabel('Search lesson plans to delete').fill(GROUP_PLAN_A)
    await expect(page.getByLabel(`Select ${GROUP_PLAN_A}`)).toBeVisible()
    await expect(page.getByLabel(`Select ${GROUP_PLAN_B}`)).toHaveCount(0)
    await expect(sgPick(page, sgLabel)).toHaveCount(0)
    await expect(strandPick(page, GROUP_STRAND, `${fx.subject.name} · Grade 12`)).toHaveCount(0)
    // …and the row carries its scope inline instead, since the headings are gone.
    await expect(
      (await panelRegion(page, 'Delete a plan (all versions)')).locator('.lp-manage__meta'),
    ).toContainText(sgLabel)

    // The button still counts the hidden pick — so the panel says so, and offers a way out. Without
    // this an administrator can search, see one row, and delete two.
    await expect(page.getByRole('button', { name: /Delete selected \(1\)/ })).toBeVisible()
    await expect(page.locator('.lp-delete-plans__hidden')).toContainText(
      '1 lesson plan selected but not shown',
    )
    await page.getByRole('button', { name: 'Clear', exact: true }).click()
    await expect(page.locator('.lp-delete-plans__hidden')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Clear', exact: true })).toHaveCount(0)
  })

  // The OTHER group level. Deliberately CANCELS rather than deleting: this subject-grade holds the
  // shared fixture (its plan, its candidate version, the Repair plan and the strand-77 pair), so a
  // real delete here would strip the world every other test in this file depends on. Selection,
  // descendant fan-out and the confirmation copy are all observable without going through with it.
  test('Site Admin can select a whole subject-grade; the confirmation names it', async ({
    page,
  }) => {
    await loginAs(page, 'siteAdmin')
    await page.goto(`${BASE}/manage`)
    await openDeletePanel(page)
    const sgLabel = `${fx.subject.name} · Grade 12`

    await sgPick(page, sgLabel).check()

    // Every descendant strand ticks, across BOTH strands — the strand-77 pair and the coordinate-less
    // plans that group under "Other".
    const strandBox = strandPick(page, GROUP_STRAND, `${fx.subject.name} · Grade 12`)
    await expect(strandBox).toBeChecked()
    expect(await strandBox.evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(false)
    await expect(strandPick(page, 'Other', sgLabel)).toBeChecked()
    // …and so does every plan row beneath them, once their strands are opened.
    await openStrands(await panelRegion(page, 'Delete a plan (all versions)'))
    for (const title of [GROUP_PLAN_A, GROUP_PLAN_B, POINTERLESS_TITLE]) {
      await expect(page.getByLabel(`Select ${title}`)).toBeChecked()
    }

    await page.getByRole('button', { name: /Delete selected/ }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText(`in ${sgLabel}`)
    // The taxonomy carve-out: a group delete removes PLANS, and says so.
    await expect(dialog).toContainText(
      'The subject grade itself stays. You can delete it from Subjects and grades once Recently deleted no longer holds its items.',
    )
    await expect(dialog).toContainText(
      'You can restore it from Manage → Recently deleted for 30 days.',
    )
    await expect(dialog.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled()

    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // Cancelling deletes nothing and keeps the selection, so a mis-click costs no work.
    await expect(page.getByLabel(`Select ${GROUP_PLAN_A}`)).toBeChecked()
  })

  test('Site Admin can delete a plan from the Delete panel', async ({ page }, testInfo) => {
    // A dark-mode device: Manage is always light, so the row is proved on what it sees.
    await page.emulateMedia({ colorScheme: 'dark' })
    await loginAs(page, 'siteAdmin')
    await page.goto(`${BASE}/manage`)
    await openDeletePanel(page)

    await page.getByLabel('Search lesson plans to delete').fill(DELETABLE_TITLE)
    const checkbox = page.getByLabel(`Select ${DELETABLE_TITLE}`)
    await expect(checkbox).toBeVisible()
    await checkbox.check()
    await page.getByRole('button', { name: /Delete selected/ }).click()

    // ONE plan: the confirmation offers restore and asks for no typed word.
    const dialog = page.getByRole('dialog')
    await expect(dialog).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    await expect(dialog).toHaveCSS('color', 'rgb(26, 26, 26)')
    await expect(dialog).toContainText('Delete 1 lesson plan, including all of its saved versions.')
    await expect(dialog).toContainText(
      'You can restore it from Manage → Recently deleted for 30 days.',
    )
    await expect(dialog.getByLabel('Type DELETE to confirm')).toHaveCount(0)
    // The admin surface's danger button once carried an extra margin past the row (Codex, #433).
    await expectPairedAtBothWidths(page, dialog, 'Delete', (w) =>
      testInfo.outputPath(`delete-plans-dark-device-${w}.png`),
    )
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()

    // After the sequential by-ID delete + router.refresh(), the row is gone.
    await expect(page.getByLabel(`Select ${DELETABLE_TITLE}`)).toHaveCount(0)
  })

  test('Site Admin deletes a whole strand from one group checkbox', async ({ page }) => {
    await loginAs(page, 'siteAdmin')
    await page.goto(`${BASE}/manage`)
    await openDeletePanel(page)

    const sg = `${fx.subject.name} · Grade 12`
    await strandPick(page, GROUP_STRAND, sg).check()
    // Ticking a CLOSED strand selects its plans without opening it (issue 1144).
    await expect(strandToggle(page, GROUP_STRAND, sg)).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByLabel(`Select ${GROUP_PLAN_A}`)).toHaveCount(0)
    // Opening it shows those plans already ticked.
    await openStrands(await panelRegion(page, 'Delete a plan (all versions)'))
    await expect(page.getByLabel(`Select ${GROUP_PLAN_A}`)).toBeChecked()
    await expect(page.getByLabel(`Select ${GROUP_PLAN_B}`)).toBeChecked()

    // The subject-grade above it is now INDETERMINATE — its other strands are untouched. Read off the
    // DOM property: `indeterminate` has no attribute and no Playwright matcher.
    const sgBox = sgPick(page, `${fx.subject.name} · Grade 12`)
    await expect(sgBox).not.toBeChecked()
    expect(await sgBox.evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(true)

    await page.getByRole('button', { name: /Delete selected \(2\)/ }).click()
    const dialog = page.getByRole('dialog')
    // Named, not just counted — the confirmation says WHICH strand.
    await expect(dialog).toContainText(`Delete ALL 2 lesson plans in ${GROUP_STRAND}`)
    await expect(dialog).toContainText(
      'You can restore it from Manage → Recently deleted for 30 days.',
    )

    // Above one plan the word must be typed before Delete is live.
    const confirm = dialog.getByRole('button', { name: 'Delete', exact: true })
    await expect(confirm).toBeDisabled()
    await dialog.getByLabel('Type DELETE to confirm').fill('DELETE')
    await expect(confirm).toBeEnabled()
    await confirm.click()

    await expect(page.getByLabel(`Select ${GROUP_PLAN_A}`)).toHaveCount(0)
    await expect(page.getByLabel(`Select ${GROUP_PLAN_B}`)).toHaveCount(0)
    // The strand was derived from those plans, so its heading goes with them.
    await expect(strandPick(page, GROUP_STRAND, `${fx.subject.name} · Grade 12`)).toHaveCount(0)
  })

  /**
   * The accordion shell (D7/D7a). These assert the MECHANICS the design doc specifies, each of which
   * would otherwise be settled by whichever implementation an author reached for first:
   * conditional-render vs `hidden`, `router.push` vs `replaceState`, and what a stale deep link does.
   */
  test.describe('accordion', () => {
    /**
     * ⚑ ONE `loginAs` PER TEST — the whole file's idiom, and not a stylistic one. `login()` navigates
     * to `/login` and waits for the email input, but an authenticated session redirects away from
     * that route, so a second sign-in inside one test hangs until the 30s timeout. The first draft
     * covered both roles in a single test and failed in CI for exactly that reason.
     */
    test('a Teacher with editing access lands on their saved lesson-plan versions', async ({
      page,
    }) => {
      await loginAs(page, 'editor')
      await page.goto(`${BASE}/manage`)
      await expect(page.getByRole('button', { name: /^Your saved versions/ })).toHaveAttribute(
        'aria-expanded',
        'true',
      )
    })

    test('a Site Admin, who sees several sections, starts fully collapsed', async ({ page }) => {
      // This is the redesign's whole point (the page grows long and unwieldy), so it is pinned
      // rather than left as an emergent default.
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage`)
      // ⚑ THE TOP-LEVEL BOXES, not the old six section headings. Three of those names
      // (`Subjects`, `Subject grades`, `Roles & Access`) are NESTED as of 2026-08-18, so they sit
      // inside a closed `[hidden]` panel — out of the accessibility tree entirely, which is why this
      // failed with "element(s) not found" rather than with the wrong attribute value. A hidden
      // control is not a collapsed control, and asserting `aria-expanded=false` on one asserts nothing.
      // ⚑ "Delete individual versions" IS NOT IN THIS LIST because it is nested now — a button inside a closed
      // panel, absent from the accessibility tree, and asserting `aria-expanded=false` on a hidden
      // control asserts nothing (the same trap the note above records for Subjects / Subject grades /
      // Roles & Access).
      //
      // ⚑ `System` IS in it, and had been missing since before this list was last edited — so the
      // census skipped a Site-Admin box entirely and nothing noticed.
      for (const name of ['People', 'Subjects and grades', 'Lesson plans', 'Backups']) {
        await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute(
          'aria-expanded',
          'false',
        )
      }
      await openPanel(page, 'Lesson plans')
      await expect(
        page.getByRole('button', { name: 'Delete a plan (all versions)', exact: true }),
      ).toHaveAttribute('aria-expanded', 'false')
    })

    test('toggling writes the URL but adds NO history entry', async ({ page }) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage`)
      const depth = () => page.evaluate(() => window.history.length)
      const before = await depth()

      // Two TOP-LEVEL boxes, deliberately: this test is about `replaceState` and history depth, and
      // driving it through a nested panel would make it depend on the parent being open first.
      // (It used to use Roles & Access, which is nested as of 2026-08-18.)
      await openPanel(page, 'Subjects and grades')
      await expect(page).toHaveURL(/[?&]open=[^&]*curriculum/)
      await openPanel(page, 'Lesson plans')
      await expect(page).toHaveURL(new RegExp(`[?&]open=[^&]*plans${SEP}curriculum`))

      // ⚑ The point of `replaceState` (D7a): a reader who opened four panels must not have to press
      // Back four times to leave the page. `router.push` here would also re-run the dashboard server
      // component and its ~9 queries on every click.
      expect(await depth()).toBe(before)

      // …and closing removes it again rather than accumulating stale ids.
      await page.getByRole('button', { name: 'Subjects and grades', exact: true }).click()
      await expect(page).toHaveURL(/[?&]open=[^&]*plans/)
      await expect(page).not.toHaveURL(/curriculum/)
      expect(await depth()).toBe(before)
    })

    test('open state survives a genuine reload', async ({ page }) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage`)
      await openPanel(page, 'Subjects and grades')
      // A full page load is the case React state cannot survive and the reason the URL carries this
      // at all (D7).
      await page.reload()
      await expect(
        page.getByRole('button', { name: 'Subjects and grades', exact: true }),
      ).toHaveAttribute('aria-expanded', 'true')
    })

    test('a deep link opens the named panels, including a nested one', async ({ page }) => {
      await loginAs(page, 'siteAdmin')
      // `plans.delete` without `plans` — the ancestor must be opened too, or the child would be
      // rendered inside a hidden parent and the URL would describe a state the page is not in.
      await page.goto(`${BASE}/manage?open=plans.delete`)
      await expect(page.getByRole('button', { name: 'Lesson plans', exact: true })).toHaveAttribute(
        'aria-expanded',
        'true',
      )
      await expect(
        page.getByRole('button', { name: 'Delete a plan (all versions)', exact: true }),
      ).toHaveAttribute('aria-expanded', 'true')
      await expect(page.getByLabel('Search lesson plans to delete')).toBeVisible()
    })

    test('unknown and role-inaccessible panel ids are ignored silently and scrubbed', async ({
      page,
    }) => {
      // A Subject Admin following a link containing a Site-Admin panel id must land on a normal page
      // — not an error, and not an empty panel implying something was withheld (D7a).
      await loginAs(page, 'subjectAdmin')
      // ⚑ The three ids are chosen to be one of each kind, and they were re-picked on 2026-08-18
      // because the regrouping changed which spelling is which: `curriculum` is now a real panel that
      // this caller cannot see (it was a retired id before), `nonsense` is unknown, and the valid one
      // is nested — so this also pins that a deep link opens a non-Site-Admin's ancestor for them.
      await page.goto(`${BASE}/manage?open=curriculum,nonsense,users.access&at=sg-999`)
      await expect(page.getByRole('heading', { name: 'Manage', exact: true })).toBeVisible()
      await expect(
        page.getByRole('button', { name: 'Roles & Access', exact: true }),
      ).toHaveAttribute('aria-expanded', 'true')
      // The URL is rewritten to what the page is actually showing: the inaccessible id, the typo and
      // the consumed one-shot `at` are all gone, and the valid one survives.
      await expect(page).toHaveURL(new RegExp(`[?&]open=users\\.access(&|$)`))
      await expect(page).not.toHaveURL(/curriculum|nonsense|at=/)
    })

    test('the disclosure is operable from the keyboard', async ({ page }) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage`)
      // A top-level box, so the test drives the disclosure itself rather than first having to open a
      // parent (Roles & Access became nested on 2026-08-18).
      const trigger = page.getByRole('button', { name: 'Subjects and grades', exact: true })
      await trigger.focus()
      await page.keyboard.press('Enter')
      await expect(trigger).toHaveAttribute('aria-expanded', 'true')
      await page.keyboard.press('Space')
      await expect(trigger).toHaveAttribute('aria-expanded', 'false')
      // The control keeps focus across the toggle — a disclosure that drops the user at the top of
      // the document on every press is unusable by keyboard.
      await expect(trigger).toBeFocused()
    })

    /**
     * Each section's bar is a full-width control of at least 44 CSS px at EVERY width (issue 619). Each
     * role is checked at desktop and phone widths, with one login per test (the file's rule): changing
     * the viewport and reloading does not sign in again. The bar is the control, so the box measured is
     * the bar's own box, not its text's.
     */
    async function expectSectionBars(page: Page, width: number): Promise<void> {
      const bars = page.locator('.lp-manage__section > .lp-accordion > h3 > .lp-accordion__trigger')
      const count = await bars.count()
      expect(count, `top-level bars at ${width}px`).toBeGreaterThan(1)
      for (let i = 0; i < count; i++) {
        const bar = bars.nth(i)
        const box = await bar.boundingBox()
        const section = await bar.locator('xpath=ancestor::section[1]').boundingBox()
        expect(box, `top-level bar ${i} is rendered at ${width}px`).not.toBeNull()
        expect(
          box!.height,
          `top-level bar ${i} is a 44px target at ${width}px`,
        ).toBeGreaterThanOrEqual(44)
        // Full width: the bar fills its box inside the 1px outline on each side.
        expect(box!.width, `top-level bar ${i} fills its box at ${width}px`).toBeGreaterThanOrEqual(
          section!.width - 3,
        )
      }
    }

    test('Site Admin: the section bars hold at desktop and phone widths', async ({
      page,
    }, testInfo) => {
      await loginAs(page, 'siteAdmin')
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await page.goto(`${BASE}/manage`)
        await expectSectionBars(page, width)
        await openPanel(page, 'Subjects and grades')
        // Upload lesson plans, presentations and documents is a disclosure like the other top-level rows; its form opens in place.
        await expect(
          page.getByRole('button', {
            name: 'Upload lesson plans, presentations and documents',
            exact: true,
          }),
        ).toHaveAttribute('aria-expanded', 'false')
        await testInfo.attach(`manage-site-admin-${width}px`, {
          body: await page.screenshot({ fullPage: true }),
          contentType: 'image/png',
        })
      }
      // The keyboard expands the row in place, on the same page, and the picker is then reachable.
      await page.setViewportSize({ width: 1280, height: 900 })
      const uploadRow = page.getByRole('button', {
        name: 'Upload lesson plans, presentations and documents',
        exact: true,
      })
      await uploadRow.focus()
      await page.keyboard.press('Enter')
      await expect(uploadRow).toHaveAttribute('aria-expanded', 'true')
      await expect(
        page.getByText(
          'Choose a ZIP, a folder or individual files. The site works out what each file is.',
        ),
      ).toBeVisible()
      await expect(page).toHaveURL(/\/manage(\?|$)/)
      await expect(page.getByLabel('Files', { exact: true })).toBeVisible()
      // The same row closes again with Space; the form stays mounted, so only the row's state changes.
      await uploadRow.focus()
      await page.keyboard.press(' ')
      await expect(uploadRow).toHaveAttribute('aria-expanded', 'false')
    })

    test('Subject Admin: the section bars hold at desktop and phone widths', async ({
      page,
    }, testInfo) => {
      await loginAs(page, 'subjectAdmin')
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 })
        await page.goto(`${BASE}/manage`)
        await openPanel(page, 'Roles & Access')
        await expectSectionBars(page, width)
        // The Upload row is a disclosure, the same as the other top-level rows.
        await expect(
          page.getByRole('button', {
            name: 'Upload lesson plans, presentations and documents',
            exact: true,
          }),
        ).toHaveAttribute('aria-expanded', 'false')
        await testInfo.attach(`manage-subject-admin-${width}px`, {
          body: await page.screenshot({ fullPage: true }),
          contentType: 'image/png',
        })
      }
    })

    /**
     * ⚑ THE TEST THAT FAILS IF A PANEL IS CONDITIONALLY RENDERED (D7a, review round 5).
     *
     * `{open && <Panel/>}` is the shorter and more natural thing to write, and it silently destroys a
     * half-built multi-select or a chosen upload file on any stray click of a heading. Nothing else in
     * this file would notice.
     */
    test('closing a panel does not destroy its state: search and selection survive reopen', async ({
      page,
    }) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage`)
      await openDeletePanel(page)

      await page.getByLabel('Search lesson plans to delete').fill(STATE_PLAN)
      await page.getByLabel(`Select ${STATE_PLAN}`).check()
      await expect(page.getByRole('button', { name: /Delete selected \(1\)/ })).toBeVisible()

      // Close the OUTER panel — the stray-click case, which hides the whole subtree.
      await page.getByRole('button', { name: 'Lesson plans', exact: true }).click()
      await expect(page.getByLabel('Search lesson plans to delete')).toBeHidden()

      // Reopen BOTH: closing a parent also closes its children, so that reopening it does not spring
      // back to a subtree the user last saw several interactions ago. The work is preserved either
      // way — that is what this test is about — but it takes the same two clicks to get back to it.
      await openDeletePanel(page)
      await expect(page.getByLabel('Search lesson plans to delete')).toHaveValue(STATE_PLAN)
      await expect(page.getByLabel(`Select ${STATE_PLAN}`)).toBeChecked()
      await expect(page.getByRole('button', { name: /Delete selected \(1\)/ })).toBeVisible()
    })

    test('Delete individual versions has a search that filters the rows (D3)', async ({ page }) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage`)
      await openPanel(page, 'Lesson plans')
      await openPanel(page, 'Delete individual versions')
      // Scoped to the panel's own region (`panelRegion`'s ⚑): since Proposal B the sibling panels
      // hold lists and empty states of their own.
      const region = await panelRegion(page, 'Delete individual versions')
      // Its own accessible name: an administrator's page has a second list (Your saved versions).
      const search = region.getByLabel('Search versions to delete')
      await expect(search).toBeVisible()

      await expect(
        region.locator('.lp-manage__row-main .lp-manage__meta', { hasText: MARK }),
      ).toHaveCount(1)
      await search.fill('definitely-no-such-version')
      await expect(
        region.locator('.lp-manage__row-main .lp-manage__meta', { hasText: MARK }),
      ).toHaveCount(0)
      // A query that matches nothing says so, rather than falling back to the instructional empty
      // state — which would read as "you have never saved anything".
      await expect(region.locator('.lp-manage__empty')).toContainText('No saved versions match')
      await expect(region.locator('.lp-manage__list')).toHaveCount(0)
    })
  })

  test.describe('Users panel', () => {
    test('People and Roles & Access share compact names and emails with safe narrow-screen wrapping', async ({
      page,
    }) => {
      const original = fx.users.editor
      const name = 'MaryMargaret Welch'
      const email = `compact-${original.id}@example.test`
      // Use a representative identity for geometry, then restore the marked fixture for teardown.
      await fx.payload.update({
        collection: 'users',
        id: original.id,
        data: { name, email },
        overrideAccess: true,
      })
      const accountRow = (address: string) =>
        page.locator('.lp-users .lp-users__row').filter({ hasText: address })
      const editingRow = (address: string) =>
        page
          .locator(`#roles-group-${fx.subjectGrade.id} .lp-manage__row--tight`)
          .filter({ has: page.locator('.lp-manage__who-email').filter({ hasText: address }) })
      const openAt = async (width: number, address: string) => {
        await page.setViewportSize({ width, height: 900 })
        await page.goto(`${BASE}/manage?open=users.accounts,users.access`)
        await page.getByLabel('Search users by name or email').fill(address)
        // The browser loads this list, so once it shows the page answers clicks.
        await expect(accountRow(address)).toBeVisible()
        // On a phone Roles & Access is a read-only table with no panel.
        if (width > 640) await openAccessCell(page, fx.subjectGrade.id)
      }
      try {
        await loginAs(page, 'siteAdmin')
        for (const width of [1024, 1280, 1440, 360, 390]) {
          await openAt(width, email)
          const summary = accountRow(email).locator('.lp-users__summary')
          const editing = editingRow(email)
          const rows = width > 640 ? [summary, editing] : [summary]
          for (const row of rows) await expect(row).toBeVisible()
          await expect(summary).toHaveAttribute('aria-expanded', 'false')
          await expect(summary.locator('.lp-users__summary-meta')).toContainText('Teacher')

          const styles = []
          for (const row of rows) {
            const identity = row.locator('.lp-manage__who')
            await expect(identity.locator('.lp-manage__who-name')).toHaveText(name)
            await expect(identity.locator('.lp-manage__who-email')).toHaveText(email)
            styles.push(
              await identity.evaluate((el) => {
                const style = getComputedStyle(el)
                return [style.display, style.alignItems, style.gap, style.flexWrap]
              }),
            )
            if (width > 640) {
              // Both read at one moment: the page still scrolls to the opened panel, and between two
              // `boundingBox()` calls that looks like a name and an email on different lines.
              const { nameBounds, emailBounds } = await identity.evaluate((el) => {
                const bounds = (part: string) =>
                  el.querySelector(`.lp-manage__who-${part}`)!.getBoundingClientRect().toJSON()
                return { nameBounds: bounds('name'), emailBounds: bounds('email') }
              })
              expect(Math.abs(nameBounds.y - emailBounds.y)).toBeLessThanOrEqual(4)
              expect(emailBounds.x).toBeGreaterThan(nameBounds.right)
            }
          }
          if (width > 640) {
            expect(styles[0]).toEqual(styles[1])
            await expect(summary).toHaveCSS(
              'padding-top',
              await editing.evaluate((el) => getComputedStyle(el).paddingTop),
            )
            // A single identity line plus compact padding; the former forced column was ~70px.
            expect((await summary.boundingBox())!.height).toBeLessThanOrEqual(48)
          } else {
            expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44)
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
          for (const [index, row] of rows.entries()) {
            await test.info().attach(`${['accounts', 'editing-access'][index]}-${width}`, {
              body: await row.screenshot(),
              contentType: 'image/png',
            })
          }
        }

        // Long enough to need wrapping at 360px, and inside user search's 120-character limit.
        const longEmail = `compact-${original.id}-${'long-address'.repeat(6)}@example.test`
        await fx.payload.update({
          collection: 'users',
          id: original.id,
          data: { email: longEmail },
          overrideAccess: true,
        })
        for (const width of [360, 390]) {
          await openAt(width, longEmail)
          const address = accountRow(longEmail).locator('.lp-manage__who-email')
          await expect(address).toHaveText(longEmail)
          const bounds = await address.boundingBox()
          expect(bounds!.x).toBeGreaterThanOrEqual(0)
          expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        }
      } finally {
        await fx.payload.update({
          collection: 'users',
          id: original.id,
          data: { name: original.name, email: original.email },
          overrideAccess: true,
        })
      }
    })

    test('loads only when opened; disclosures preserve a draft and actions remain usable on mobile', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await loginAs(page, 'siteAdmin')
      const searches: string[] = []
      page.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/users/search') searches.push(request.url())
      })

      await page.goto(`${BASE}/manage`)
      await expect(page.getByRole('button', { name: 'People', exact: true })).toHaveAttribute(
        'aria-expanded',
        'false',
      )
      // Negative assertions need to let the zero-delay lazy effect run. If the panel fetched merely
      // because it was mounted inside a hidden accordion, this pause observes it.
      await page.waitForTimeout(300)
      expect(searches).toHaveLength(0)

      await openPanel(page, 'People')
      const accounts = await panelRegion(page, 'People')
      await expect(accounts.getByRole('button', { name: 'Add people', exact: true })).toBeVisible()
      const row = await openUser(page, MANAGE_USER_EMAIL)
      expect(searches.length).toBeGreaterThan(0)
      await expect(row.locator('.lp-users__summary-meta')).toContainText('Teacher')
      await expect(row.getByRole('heading', { name: 'Access', exact: true })).toBeVisible()
      await expect(
        row.locator('.lp-users__access').getByText('Edit', { exact: true }),
      ).toBeVisible()
      await expect(row.getByRole('heading', { name: 'Account', exact: true })).toBeVisible()
      const details = row.locator('.lp-users__details')
      await expect(details).toHaveCSS('display', 'grid')

      // Both disclosure layers stay mounted. A half-edited name survives a row close/reopen, while
      // the load-bearing `[hidden]` rule still wins over the visible grid declaration.
      const name = row.getByLabel('Display name')
      await name.fill(`${MANAGE_USER_NAME} draft`)
      await row.locator('.lp-users__summary').click()
      await expect(details).toBeHidden()
      await expect(details).toHaveCSS('display', 'none')
      await row.locator('.lp-users__summary').click()
      await expect(name).toHaveValue(`${MANAGE_USER_NAME} draft`)

      // D12: the simple management workflow is fully available on phones, with touch-sized stacked
      // controls and no page-level horizontal overflow.
      const geometry = await page.evaluate(() => {
        const action = document.querySelector<HTMLElement>(
          '.lp-users__details:not([hidden]) .lp-users__account .lp-users__actions .btn',
        )
        const actions = document.querySelector<HTMLElement>(
          '.lp-users__details:not([hidden]) .lp-users__account .lp-users__actions',
        )
        const actionRect = action?.getBoundingClientRect()
        const actionsRect = actions?.getBoundingClientRect()
        return {
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          actionHeight: actionRect?.height ?? 0,
          actionWidth: actionRect?.width ?? 0,
          actionsWidth: actionsRect?.width ?? 0,
        }
      })
      expect(geometry.overflow).toBeLessThanOrEqual(0)
      expect(geometry.actionHeight).toBeGreaterThanOrEqual(44)
      expect(geometry.actionWidth).toBeGreaterThanOrEqual(geometry.actionsWidth - 1)
    })

    test('row actions call the PR 2a account endpoints and show their resulting state', async ({
      page,
    }) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage?open=users.accounts`)

      let row = await openUser(page, MANAGE_USER_EMAIL)
      await row.getByLabel('Display name').fill(MANAGE_USER_RENAMED)
      await row.getByRole('button', { name: 'Save profile', exact: true }).click()
      await expect(row.locator('.lp-users__summary')).toContainText(MANAGE_USER_RENAMED)

      await row.getByRole('button', { name: 'Make a password reset', exact: true }).click()
      // No school address for teachers is saved, so the link uses this browser's address (issue 979).
      const resetLink = await row.getByLabel(/Password reset link/).inputValue()
      await expect(
        row.getByRole('heading', { name: `Password reset for ${MANAGE_USER_RENAMED}` }),
      ).toBeVisible()
      await expect(
        row.getByRole('heading', { name: '1. On a phone: scan this QR code' }),
      ).toBeVisible()
      await expect(
        row.getByRole('heading', { name: '2. On a laptop: use this reset code' }),
      ).toBeVisible()
      await expect(row.getByRole('heading', { name: '3. Or send the reset link' })).toBeVisible()
      await expect(row.getByText('Works for 60 minutes.').first()).toBeVisible()
      await expect(row.getByText('Works for 15 minutes.')).toBeVisible()
      expect(resetLink.startsWith(`${new URL(BASE).origin}/reset-password?token=`), resetLink).toBe(
        true,
      )
      // A plain-HTTP school origin has no Clipboard API: the copy must fall back to instructions,
      // not throw before its error handling is attached (audit F-C63-006).
      await page.evaluate(() =>
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }),
      )
      await row.getByRole('button', { name: 'Copy link', exact: true }).click()
      await expect(
        row.getByText('Could not copy automatically — select and copy the link below.'),
      ).toBeVisible()

      const siteAdmin = row.getByRole('checkbox', { name: /^Site administrator/ })
      const saveAccess = row.getByRole('button', { name: 'Save access' })
      const subjectAccess = row.getByRole('combobox', { name: `${fx.subject.name}, Grade 12` })
      await siteAdmin.check()
      const grantPrompt = await acceptConfirmation(page, () => saveAccess.click())
      expect(grantPrompt).toContain(
        `Grant Site Administrator to ${MANAGE_USER_RENAMED} — ${MANAGE_USER_EMAIL}?`,
      )
      await expect(row.locator('.lp-users__summary-meta')).toContainText('Site administrator')
      await expect(siteAdmin).toBeChecked()
      await expect(saveAccess).toBeDisabled()
      await expect(subjectAccess).toBeDisabled()
      await expect(
        row.getByText(
          'Untick Site administrator to set access for individual subjects and grades.',
        ),
      ).toBeVisible()

      await siteAdmin.uncheck()
      await expect(subjectAccess).toBeEnabled()
      const revokePrompt = await acceptConfirmation(page, () => saveAccess.click())
      expect(revokePrompt).toContain(
        `Remove Site Administrator from ${MANAGE_USER_RENAMED} — ${MANAGE_USER_EMAIL}?`,
      )
      await expect(row.locator('.lp-users__summary-meta')).toContainText('Teacher')
      await expect(siteAdmin).not.toBeChecked()

      const disablePrompt = await acceptConfirmation(page, () =>
        row.getByRole('button', { name: 'Disable sign-in', exact: true }).click(),
      )
      expect(disablePrompt).toContain(
        `Disable sign-in for ${MANAGE_USER_RENAMED} — ${MANAGE_USER_EMAIL}?`,
      )
      expect(disablePrompt).toContain('Every live session will end immediately.')
      await expect(row.locator('.lp-users__summary-meta')).toContainText('Sign-in disabled')
      await expect(
        row.getByRole('button', { name: 'Make a password reset', exact: true }),
      ).toHaveCount(0)

      await acceptConfirmation(page, () =>
        row.getByRole('button', { name: 'Enable sign-in', exact: true }).click(),
      )
      await expect(row.getByRole('button', { name: 'Disable sign-in', exact: true })).toBeVisible()
      await expect(row.locator('.lp-users__summary-meta')).not.toContainText('Sign-in disabled')

      // The browser stack runs without SMTP — an email-less site, so an unverified account is one
      // awaiting this administrator's approval (with SMTP the same action reads "Mark verified").
      row = await openUser(page, UNVERIFIED_USER_EMAIL)
      await expect(row.locator('.lp-users__summary-meta')).toContainText('Awaiting approval')
      await row.getByRole('button', { name: 'Approve', exact: true }).click()
      await expect(row.locator('.lp-users__summary-meta')).not.toContainText('Awaiting approval')
      await expect(row.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)

      row = await openUser(page, DELETE_USER_EMAIL)
      const deletePrompt = await acceptConfirmation(page, () =>
        row.getByRole('button', { name: 'Delete account', exact: true }).click(),
      )
      // `personLabel`'s em-dash form — the SAME string the Editing-access widget's remove dialog uses
      // on this page. The panel shipped with its own `Name (email)` spelling, and this assertion was
      // what held the fork in place.
      expect(deletePrompt).toContain(`Delete ${DELETE_USER_NAME} — ${DELETE_USER_EMAIL}?`)
      expect(deletePrompt).toContain('authored 0 versions; 0 are currently Official.')
      expect(deletePrompt).toContain('their author attribution becomes unknown')
      expect(deletePrompt).toContain('Messages, favourites and edit-recovery rows are deleted')
      expect(deletePrompt).toContain('This cannot be undone.')
      await expect(row).toHaveCount(0)
    })

    test('People saves and removes subject access, explains replacement, and reloads after a refusal', async ({
      page,
    }) => {
      test.setTimeout(90_000)
      const createGrade = (grade: number) =>
        fx.payload.create({
          collection: 'subject-grades',
          data: { subject: fx.subject.id, grade },
          overrideAccess: true,
        })
      const grade10 = await createGrade(10)
      const grade11 = await createGrade(11)
      const target = await createUserVerified(fx.payload, {
        name: `${MARK}Alice Achieng`,
        email: `${MARK}access-target@example.com`.toLowerCase(),
        password: fx.password,
        firstSignInPending: false,
      })
      const incumbent = await createUserVerified(fx.payload, {
        name: `${MARK}Ruth Njeri`,
        email: `${MARK}access-incumbent@example.com`.toLowerCase(),
        password: fx.password,
        assignments: [{ subjectGrade: grade10.id, role: 'subjectAdmin' }],
      })
      await createUserVerified(fx.payload, {
        name: `${MARK}Waiting Teacher`,
        email: `${MARK}access-waiting@example.com`.toLowerCase(),
        password: fx.password,
        _verified: false,
      })

      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage?open=users.accounts,users.access`)
      const row = await openUser(page, target.email)
      const people = page.locator('.lp-manage__section').filter({
        has: page.getByRole('heading', { name: 'People', exact: true, level: 2 }),
      })
      await expect(people.getByRole('heading', { name: /^Waiting for you \(\d+\)$/ })).toBeVisible()
      for (const name of ['People', 'Add people', 'Roles & Access']) {
        await expect(people.getByRole('heading', { name, exact: true, level: 3 })).toBeVisible()
      }
      await expect(
        people.getByText(/^(Grants|Make Site Administrator)$|\beditors?\b/i),
      ).toHaveCount(0)

      const grade10Cell = row.getByRole('combobox', { name: `${fx.subject.name}, Grade 10` })
      const grade11Cell = row.getByRole('combobox', { name: `${fx.subject.name}, Grade 11` })
      const save = row.getByRole('button', { name: 'Save access' })
      const tableCell = page.locator(`#sg-${grade10.id}`)
      const accessPanel = page.locator(`#roles-group-${grade10.id}`)
      const editing = accessPanel
        .getByRole('list', { name: 'Can edit', exact: true })
        .getByRole('listitem')
      const administration = accessPanel.getByRole('list', { name: 'Administrator', exact: true })
      await expect(row.locator('.lp-users__summary-meta')).toContainText('Teacher')
      await expect(row.locator('.lp-users__summary-meta')).toContainText('Ready to use')
      await expect(grade10Cell).toHaveValue('')
      await openAccessCell(page, grade10.id)

      const grid = row.getByRole('table', { name: 'Access by subject and grade' })
      for (const width of [1280, 360]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(grid.getByRole('columnheader', { name: 'Grade', exact: true })).toBeVisible()
        const hidden = row.getByText(
          'Grade 10 and Grade 11 are hidden here until their lesson plans arrive.',
        )
        if (width === 1280) {
          await expect(grade10Cell).toBeVisible()
          await expect(grade11Cell).toBeVisible()
          await expect(hidden).toBeHidden()
        } else {
          await expect(grade10Cell).toBeHidden()
          await expect(grade11Cell).toBeHidden()
          await expect(hidden).toBeVisible()
          await expect(row.getByRole('combobox')).toHaveCount(0)
          await expect(save).toBeHidden()
          await expect(row.getByText(COMPUTER_NOTE, { exact: true })).toBeVisible()
          const actions = row.getByRole('button', {
            name: /^(Make a password reset|Disable sign-in|Delete account)$/,
          })
          await expect(actions).toHaveCount(3)
          // Payload animates the button margin when the phone breakpoint takes effect.
          await expect(async () => {
            const bounds = await actions.evaluateAll((buttons) =>
              buttons.map((el) => {
                const { left, width } = el.getBoundingClientRect()
                return { left, width }
              }),
            )
            expect(bounds.map((rect) => rect.left)).toEqual(Array(3).fill(bounds[0].left))
            expect(bounds.map((rect) => rect.width)).toEqual(Array(3).fill(bounds[0].width))
          }).toPass({ timeout: 5_000 })
        }
        await expect
          .poll(() => grid.locator('..').evaluate((el) => el.scrollWidth <= el.clientWidth))
          .toBe(true)
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
          .toBe(width)
        await test.info().attach(`access-grid-${width}`, {
          body: await row.screenshot(),
          contentType: 'image/png',
        })
      }

      await page.setViewportSize({ width: 1280, height: 900 })
      await grade10Cell.selectOption({ label: 'Can edit' })
      await save.click()
      await expect(editing.filter({ hasText: target.email })).toBeVisible()
      await expect(tableCell).toContainText('2 can edit')
      await grade10Cell.selectOption({ label: '—' })
      await save.click()
      await expect(editing.filter({ hasText: target.email })).toHaveCount(0)

      await grade10Cell.selectOption({ label: 'Can edit' })
      await save.click()
      await expect(editing.filter({ hasText: target.email })).toBeVisible()
      await grade10Cell.selectOption({ label: 'Administers' })
      const warning = row.getByText(
        `${fx.subject.name} Grade 10 already has an administrator, ${incumbent.name}. Saving makes ${MARK}Alice its administrator instead.`,
      )
      await expect(warning).toBeVisible()
      await save.click()
      await expect(administration).toContainText(target.email)
      await expect(administration).not.toContainText(incumbent.email)
      await expect(editing.filter({ hasText: incumbent.email })).toBeVisible()
      await expect(warning).toHaveCount(0)

      // Change the saved account after the browser submits its token, before the server checks it.
      const newName = `${target.name} Updated`
      await page.route(
        `**/api/users/${target.id}/unassign-subject-admin`,
        async (route) => {
          await fx.payload.update({ collection: 'users', id: target.id, data: { name: newName } })
          await route.continue()
        },
        { times: 1 },
      )
      await grade10Cell.selectOption({ label: 'Can edit' })
      await grade11Cell.selectOption({ label: 'Can edit' })
      await save.click()
      await expect(row.locator('.inline-error')).toContainText('roles changed since')
      await expect(row.locator('.lp-users__summary')).toContainText(newName)
      await expect(grade10Cell).toHaveValue('subjectAdmin')
      await expect(grade11Cell).toHaveValue('')
      await expect(save).toBeDisabled()

      await grade10Cell.selectOption({ label: 'Can edit' })
      await save.click()
      await expect(editing.filter({ hasText: target.email })).toBeVisible()
      await expect(administration).not.toContainText(target.email)

      // With plans in all three grades, each phone cell shows the saved choice as text.
      for (const subjectGrade of [grade10.id, grade11.id]) {
        await fx.payload.create({
          collection: 'lesson-plans',
          data: { title: `${MARK}Access grid plan ${subjectGrade}`, subjectGrade },
        })
      }
      await page.setViewportSize({ width: 360, height: 900 })
      await page.goto(`${BASE}/manage?open=users.accounts`)
      const phoneRow = await openUser(page, target.email)
      const phoneGrid = phoneRow.getByRole('table', { name: 'Access by subject and grade' })
      const biologyRow = phoneGrid.getByRole('row').filter({
        has: page.getByRole('rowheader', { name: fx.subject.name, exact: true }),
      })
      await expect(biologyRow.locator('td .phone-only')).toHaveText(['Edit', '–', '–'])
      await expect(phoneRow.getByRole('combobox')).toHaveCount(0)
      await expect
        .poll(() => phoneGrid.locator('..').evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBeLessThanOrEqual(0)
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)

      // Later tests in this file expect Grades 10 and 11 to have no plans yet.
      await fx.payload.delete({
        collection: 'lesson-plans',
        where: { title: { like: `${MARK}Access grid plan` } },
        overrideAccess: true,
      })
    })
  })

  /**
   * PR 4 / D6a — who may change a Subject Administrator, and what everyone else is shown.
   *
   * ⚑ THE SERVER TEST IS NOT THIS ONE. `tests/http/userAssignments.http.spec.ts` proves the boundary
   * holds at the wire. What THIS proves is the other half the decision asks for — that the UI invites
   * exactly what the server permits, no more and no less. A guard that refuses the write while the UI
   * still offers the control produces an administrator who clicks, sees an error, and concludes the app
   * is broken; the same principle in reverse says a rule the server now permits must have a control,
   * or nobody can use it. That is "explain, don't just remove", as D12 applies it to phone editing.
   *
   * ⚑ AMENDED 2026-08-19, and the amendment moved the line rather than erasing it: appointing is now a
   * HANDOVER a Subject Administrator may perform (to an existing editor of that subject-grade), while
   * REMOVING an administrator stays Site-Admin-only. So this describe asserts one control present and
   * one absent for the same viewer, which is the whole shape of the decision.
   */
  test.describe('Roles & Access — the table and its panel (D6a)', () => {
    /** A subject-grade of this describe's own, with an administrator: the tests change its roles. */
    let chemistry: { id: number; subject: string }
    let incumbent: User

    test.beforeAll(async () => {
      const subject = await fx.payload.create({
        collection: 'subjects',
        data: { name: `${MARK}Roles Chemistry` },
        overrideAccess: true,
      })
      const subjectGrade = await fx.payload.create({
        collection: 'subject-grades',
        data: { subject: subject.id, grade: 12 },
        overrideAccess: true,
      })
      chemistry = { id: subjectGrade.id, subject: subject.name }
      incumbent = await createUserVerified(fx.payload, {
        name: `${MARK}Otieno Kamau`,
        email: `${MARK}roles-incumbent@example.com`.toLowerCase(),
        password: fx.password,
        assignments: [{ subjectGrade: subjectGrade.id, role: 'subjectAdmin' }],
      })
    })

    test('a Site Administrator opens a cell, adds and removes a person, and changes the administrator', async ({
      page,
    }, testInfo) => {
      const target = await createUserVerified(fx.payload, {
        name: `${MARK}Grace Wanjiku`,
        email: `${MARK}roles-target@example.com`.toLowerCase(),
        password: fx.password,
      })
      const targetLabel = `${target.name} — ${target.email}`
      await loginAs(page, 'siteAdmin')
      // A link to one subject-grade opens the table with that cell's panel open.
      await page.goto(`${BASE}/manage?open=users.access&at=sg-${chemistry.id}`)
      const cell = page.locator(`#sg-${chemistry.id}`)
      await expect(page.locator(`#roles-group-${chemistry.id}`)).toBeFocused()
      await expect(cell).toHaveAttribute('aria-expanded', 'true')
      await expect(cell).toContainText(incumbent.name)
      await expect(cell).toContainText('1 can edit')

      // Another cell takes the one panel over, and back.
      await openAccessCell(page, fx.subjectGrade.id)
      await expect(page.locator('.lp-roles__panel')).toHaveCount(1)
      // By keyboard: Enter opens the panel, and the next Tab reaches its first control.
      await cell.press('Enter')
      const panel = page.locator(`#roles-group-${chemistry.id}`)
      await expect(panel).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(panel.getByRole('link', { name: incumbent.name }).first()).toBeFocused()
      await expect(page.locator('.lp-roles__panel')).toHaveCount(1)
      await expect(
        panel.getByRole('heading', { name: `${chemistry.subject} · Grade 12` }),
      ).toBeVisible()
      await expect(
        panel.getByText(
          'You can choose anyone. The new administrator also gets editing access here.',
        ),
      ).toBeVisible()
      await expect(panel.locator('.lp-manage__roles-label').first()).toHaveCSS('font-weight', '600')

      const canEdit = panel.getByRole('list', { name: 'Can edit', exact: true })
      const targetRow = canEdit.getByRole('listitem').filter({ hasText: target.email })
      const add = async () => {
        await panel.getByLabel('Give editing access to').fill(targetLabel)
        await panel.getByRole('button', { name: 'Add', exact: true }).click()
        await expect(targetRow).toBeVisible()
        await expect(cell).toContainText('2 can edit')
      }
      await add()
      await testInfo.attach('roles-and-access-1280', {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      })
      const removal = await acceptConfirmation(page, () =>
        targetRow.getByRole('button', { name: /^Remove editing access for/ }).click(),
      )
      expect(removal).toContain(target.email)
      await expect(targetRow).toHaveCount(0)
      await expect(cell).toContainText('1 can edit')

      await add()
      await panel.getByRole('button', { name: 'Change administrator' }).click()
      await panel
        .getByRole('combobox', { name: /^New administrator of/ })
        .selectOption({ label: targetLabel })
      const change = await acceptConfirmation(page, () =>
        panel.getByRole('button', { name: 'Make administrator' }).click(),
      )
      expect(change).toContain(`${incumbent.email} is demoted to editing access`)
      await expect(cell).toContainText(target.name)
      await expect(targetRow.getByText('administrator', { exact: true })).toBeVisible()
      await expect(cell).toContainText('2 can edit')

      // Only a Site Administrator may leave a subject-grade with nobody running it.
      await acceptConfirmation(page, () =>
        targetRow.getByRole('button', { name: /as Subject Administrator of/ }).click(),
      )
      await expect(cell).toContainText('No administrator')
      await expect(cell.getByText('No administrator')).toHaveCSS('color', 'rgb(138, 90, 0)')

      // A name opens that person's row under People.
      await canEdit.getByRole('link', { name: incumbent.name }).click()
      const person = page.locator(`#user-${incumbent.id}`)
      await expect(person).toBeFocused()
      await expect(person).toHaveAttribute('aria-expanded', 'true')
      await expect(page.getByRole('table', { name: 'Access by subject and grade' })).toBeVisible()

      await fx.payload.update({
        collection: 'users',
        id: incumbent.id,
        data: { assignments: [{ subjectGrade: chemistry.id, role: 'subjectAdmin' }] },
        overrideAccess: true,
      })
    })

    test('a Subject Administrator opens only their own cells, and may hand over but not remove', async ({
      page,
    }) => {
      await loginAs(page, 'subjectAdmin')
      await page.goto(`${BASE}/manage?open=users.access`)
      const table = page.getByRole('table', { name: 'Roles and access' })
      // The whole table shows, with one button: the subject-grade they administer.
      const others = table
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name: chemistry.subject, exact: true }) })
      await expect(others.locator('.lp-roles__cell--locked')).toContainText(incumbent.name)
      await expect(others.getByRole('button')).toHaveCount(0)
      await expect(others).not.toContainText('@')
      await expect(table.getByRole('button')).toHaveCount(1)

      const panel = await openAccessCell(page, fx.subjectGrade.id)
      await expect(
        panel.getByText(
          'You can hand this over to someone who already has editing access here. You will stop being the administrator.',
        ),
      ).toBeVisible()
      // ⚑ Asserted as absence rather than disabled-ness: a disabled control still invites the click D6a
      // is trying to prevent. People is not their panel, so names are not links either.
      await expect(panel.getByRole('button', { name: /as Subject Administrator of/ })).toHaveCount(
        0,
      )
      await expect(panel.getByRole('link')).toHaveCount(0)

      // ⚑ THE POOL, BY IDENTITY, NOT BY COUNT. The server permits a handover only to somebody who can
      // already edit here: the fixture's editor must be offered, its teacher must not.
      await panel.getByRole('button', { name: 'Change administrator' }).click()
      const picker = panel.getByRole('combobox', { name: /^New administrator of/ })
      await expect(panel.getByRole('button', { name: 'Hand over' })).toBeVisible()
      const offered = (await picker.locator('option').allTextContents()).join(' ')
      expect(offered).toContain(fx.users.editor.email)
      expect(offered).not.toContain(fx.users.teacher.email)

      await expect(panel.getByLabel('Give editing access to')).toBeVisible()
    })

    for (const role of ['siteAdmin', 'subjectAdmin'] as const) {
      test(`${role} on a 360px phone: a read-only table that fits, and the computer-only note`, async ({
        page,
      }, testInfo) => {
        await loginAs(page, role)
        await page.setViewportSize({ width: 360, height: 800 })
        await page.goto(`${BASE}/manage?open=users.access&at=sg-${fx.subjectGrade.id}`)
        const table = page.getByRole('table', { name: 'Roles and access' })
        const row = table
          .getByRole('row')
          .filter({ has: page.getByRole('rowheader', { name: chemistry.subject, exact: true }) })
        // The marked first name, then the initial.
        await expect(row.getByText(`${MARK}Otieno K.`, { exact: true })).toBeVisible()
        await expect(table.getByRole('button')).toHaveCount(0)
        await expect(page.locator('.lp-roles__panel')).toBeHidden()
        await expect(
          (await panelRegion(page, 'Roles & Access')).getByText(
            'To change this, open Manage on a computer.',
            { exact: true },
          ),
        ).toBeVisible()
        await expect
          .poll(() => table.locator('..').evaluate((el) => el.scrollWidth <= el.clientWidth))
          .toBe(true)
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
        await testInfo.attach(`roles-and-access-${role}-360`, {
          body: await page.screenshot({ fullPage: true }),
          contentType: 'image/png',
        })
      })
    }
  })

  /**
   * Manage → Installation status (2026-08-21). The panel is Site-Admin-only and reports deployment facts.
   *
   * ⚑ THIS EXISTS FOR THE REPORTED VALUES, not the text. `lp-manage__roles-admin` once shipped with no
   * CSS rule at all and the only assertion on it checked that its text was VISIBLE — which passes on
   * unstyled markup, so nothing caught it. The `data-status` colouring carries real meaning here (an
   * `unknown` row is the operator's cue that something is down), and it is exactly the kind of rule
   * that fails silently: `--theme-warning-500` does not exist in Payload's tokens, and an undefined
   * custom property INHERITS rather than erroring, so a wrong token would have made `unknown` look
   * identical to `off`.
   */
  test.describe('Manage → Server', () => {
    test('a Site Administrator sees the deployment facts, with the status colours applied', async ({
      page,
    }) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage?open=system.deployment`)

      await expect(page.locator('.status-table__value').first()).toBeVisible()
      // Every fact names the env var that controls its capability or destination — the whole point
      // of a read-only half. It sits under "More", so open one first.
      // ⚑ `status-table__setting`, not `__who-email`: that shared class made this resolve to the Roles &
      // Access panel's hidden email span in a collapsed box.
      await page.locator('table[aria-label="Installation status"] summary').first().click()
      await expect(page.locator('.status-table__setting').first()).toBeVisible()

      /**
       * ⚑ ONE `page.evaluate`, NO PER-ELEMENT LOCATORS. The first version of this test read colours
       * through `locator(...).evaluate().catch(() => null)` so it could "skip rather than assert
       * something vacuous" — but a locator for an element that does not exist waits out its FULL
       * timeout before the catch ever runs, which killed the test and made the next assertion report
       * "Target page has been closed". Reading the whole set in one pass cannot wait for anything.
       */
      const rows = await page.evaluate(() =>
        // The Installation status table only. The Backups table uses the same tone attribute, and its
        // box is in the DOM even while closed, so scope to this one.
        [
          ...document.querySelectorAll(
            'table[aria-label="Installation status"] .status-table__value[data-status]',
          ),
        ].map((el) => ({
          tone: (el as HTMLElement).dataset.status ?? '',
          color: getComputedStyle(el).color,
        })),
      )
      expect(rows.length, 'the panel rendered no facts at all').toBeGreaterThan(0)
      for (const row of rows) expect(['danger', 'warning', 'ok', 'muted']).toContain(row.tone)

      /**
       * ⚑ THE PROPERTY IS "DISTINCT TONES RENDER DISTINCTLY", not a specific rgb() — pinning the
       * palette would break on a Payload theme change, and asserting a fixture's particular mix of
       * statuses is the census mistake this file records elsewhere. What must never happen is two
       * tones looking identical: an undefined custom property INHERITS rather than erroring, so a wrong
       * token makes `danger` indistinguishable from `muted` — the one row worth noticing looking like
       * nothing.
       */
      const colourByTone = new Map(rows.map((r) => [r.tone, r.color]))
      expect(new Set(colourByTone.values()).size).toBe(colourByTone.size)
      for (const r of rows) expect(r.color, r.tone).toBe(colourByTone.get(r.tone))
    })

    /**
     * Issue 1146: at a phone's width the status table stacks, and nothing may scroll sideways. A long
     * value (a web address, a file path) has to wrap rather than widen the page.
     */
    test('at 360px the Manage page does not scroll sideways', async ({ page }) => {
      await loginAs(page, 'siteAdmin')
      await page.setViewportSize({ width: 360, height: 800 })
      await page.goto(`${BASE}/manage?open=system.deployment,system.backups`)
      await expect(page.locator('.status-table__value').first()).toBeVisible()

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow, 'the page is wider than a 360px screen').toBeLessThanOrEqual(0)
    })

    /**
     * Issue 1381: the Installation status and Backups tables must keep whole words. Checked two ways:
     * at each medium width as laid out, and with each table forced to its narrowest width, which is
     * where a squeeze splits words ("Succeede d"). The narrow check judges each word against its normal
     * cell width, so it fails on a table that squeezes words apart.
     */
    test('the status tables keep whole words at 1100, 1280 and 768px', async ({
      page,
    }, testInfo) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage?open=system.deployment,system.backups`)
      await expect(page.locator('.status-table__value').first()).toBeVisible()
      await expect(page.getByRole('table', { name: 'Installation status' })).toHaveCount(1)
      await expect(page.getByRole('table', { name: 'Backup statements' })).toHaveCount(1)
      // Open every "More", so its description and setting are laid out and measured too.
      await page.evaluate(() =>
        document.querySelectorAll<HTMLDetailsElement>('.status-table__more').forEach((d) => {
          d.open = true
        }),
      )

      // Keep a visual before/after pair in the Playwright report. The first image recreates the old
      // `anywhere` rule that let the status column split words; the second shows the shipped rule.
      await page.setViewportSize({ width: 1100, height: 800 })
      await page.locator('.status-table td').first().waitFor({ state: 'visible' })
      const beforeScreenshotRule = await page.addStyleTag({
        content: '.status-table th, .status-table td { overflow-wrap: anywhere !important; }',
      })
      await testInfo.attach('status-tables-before-1100px', {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      })
      await beforeScreenshotRule.evaluate((style) => style.parentNode?.removeChild(style))
      await testInfo.attach('status-tables-after-1100px', {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      })

      for (const width of [1100, 1280, 768]) {
        await page.setViewportSize({ width, height: 800 })
        const { broken } = await page.evaluate(brokenWordsInPage, null)
        expect(broken, `words broken across lines at ${width}px`).toEqual([])
      }

      await page.setViewportSize({ width: 1100, height: 800 })
      const normal = await page.evaluate(brokenWordsInPage, null)
      await page.evaluate(() =>
        document.querySelectorAll<HTMLElement>('.status-table').forEach((table) => {
          table.style.width = 'min-content'
        }),
      )
      const oldWrapping = await page.addStyleTag({
        content: '.status-table th, .status-table td { overflow-wrap: anywhere !important; }',
      })
      const regressed = await page.evaluate(brokenWordsInPage, normal.widths)
      expect(
        regressed.broken.length,
        'the old wrapping rule reproduces the split-word bug',
      ).toBeGreaterThan(0)
      await oldWrapping.evaluate((style) => style.parentNode?.removeChild(style))
      const squeezed = await page.evaluate(brokenWordsInPage, normal.widths)
      expect(squeezed.broken, 'a table squeezed to its narrowest width splits words').toEqual([])
    })

    test('the status tables keep whole words, and do not scroll sideways, at 360px', async ({
      page,
    }) => {
      await loginAs(page, 'siteAdmin')
      await page.setViewportSize({ width: 360, height: 800 })
      await page.goto(`${BASE}/manage?open=system.deployment,system.backups`)
      await expect(page.locator('.status-table__value').first()).toBeVisible()
      await page.evaluate(() =>
        document.querySelectorAll<HTMLDetailsElement>('.status-table__more').forEach((d) => {
          d.open = true
        }),
      )

      const { broken } = await page.evaluate(brokenWordsInPage, null)
      expect(broken, 'words broken across lines at 360px').toEqual([])
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow, 'the page is wider than a 360px screen').toBeLessThanOrEqual(0)
    })

    /**
     * Design A5. A clean CI host has no backup records, a developer's may — so this pins what is true
     * on every host: each statement has one of the four states, distinct states look distinct, "Full
     * recovery" reads "Not yet tested" until Phase B, and the operator details start collapsed.
     */
    test('a Site Administrator sees the backup statements, each with its own state', async ({
      page,
    }) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage?open=system.backups`)

      const statements = await page.evaluate(() =>
        [...document.querySelectorAll('table[aria-label="Backup statements"] tr[data-row]')].map(
          (tr) => {
            const value = tr.querySelector('.status-table__value') as HTMLElement | null
            return {
              key: (tr as HTMLElement).dataset.row,
              tone: value?.dataset.status ?? '',
              value: value?.textContent ?? '',
              color: value ? getComputedStyle(value).color : '',
            }
          },
        ),
      )
      // Older records keep their original keys; Part 3a prefixes each destination's facts. Only the
      // facts every host shows are pinned: a host with no backups (CI) shows its default disk folder
      // as "None set up" alone, without routine or last-attempt lines (2026-10-27).
      const factKeys = statements.map((s) => s.key?.split(':').at(-1))
      expect(factKeys).toEqual(expect.arrayContaining(['freshness', 'fullRecovery', 'contact']))
      for (const s of statements) expect(['ok', 'warning', 'danger', 'muted']).toContain(s.tone)
      expect(statements.find((s) => s.key === 'fullRecovery')).toMatchObject({
        tone: 'warning',
        value: 'Not yet tested',
      })
      const colourByTone = new Map(statements.map((s) => [s.tone, s.color]))
      expect(new Set(colourByTone.values()).size).toBe(colourByTone.size)

      await expect(page.locator('details.lp-manage__technical')).not.toHaveAttribute('open')
      await expect(page.getByText('If you ever need to restore')).toBeVisible()
    })

    test('a Subject Administrator has no Installation status box, and the deep link is scrubbed', async ({
      page,
    }) => {
      await loginAs(page, 'subjectAdmin')
      await page.goto(`${BASE}/manage?open=system.deployment`)

      await expect(page.locator('.status-table__value')).toHaveCount(0)
      /**
       * ⚑ ASSERT THE ID IS GONE, not where the scrub lands. The property is that a role-inaccessible
       * id never survives in the URL; which panel they land on is a fixture detail.
       */
      await expect(page).not.toHaveURL(/system/)
    })
  })

  /**
   * PR 3 — the taxonomy panels. The SERVER side of both guards is already covered by
   * `tests/int/taxonomyDelete.int.spec.ts`; what is untested until here is whether their messages
   * ever reach a human. That is the entire premise of these panels: the design doc specifies
   * "surface the existing 409 guard messages rather than implementing new guards", and a panel that
   * collapsed a 409 into "Delete failed" would leave the guards working and useless.
   */
  test.describe('Taxonomy panels', () => {
    /**
     * ⚑ REWRITTEN 2026-10-17 FOR THE UNIFIED MATRIX (`9ebc844`). The two panels these cases drove —
     * `curriculum.subjects` with an "Add a subject" form, `curriculum.subject-grades` with an "Add a
     * subject grade" form and one row per grade — were replaced by ONE grid: subjects are rows, grades
     * are columns, and a subject-grade exists exactly where its checkbox is ticked. The behaviours
     * worth pinning survived the redesign and are pinned again here: compact desktop controls, no
     * page overflow on a phone, the cascade-naming confirmation, the guard's own refusal text, and
     * the subject-with-grades refusal. The old "duplicate subject grade" case is gone because the
     * grid cannot ask for one — a ticked cell IS the existing record, and "+ Grade" refuses a grade
     * column that already exists (asserted below). The server-side duplicate guard is unchanged.
     */
    const grid = (page: Page) => page.locator('.lp-sg')
    const gridError = (page: Page) => page.locator('.lp-sg .inline-error')

    test('desktop subject controls stay compact', async ({ page }) => {
      await loginAs(page, 'siteAdmin')
      for (const width of [1024, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await page.goto(`${BASE}/manage?open=curriculum`)
        const bounds = await grid(page).boundingBox()
        const add = page.getByRole('form', { name: 'Add a subject', exact: true })
        for (const input of await add.locator('input').all()) {
          const rect = await input.boundingBox()
          expect(rect!.width).toBeLessThan(bounds!.width / 2)
        }
        await expect(page.getByRole('checkbox', { name: `${MARK}Biology Grade 12` })).toBeVisible()
      }
    })

    // Phones upload too, for technicians setting up a school (#791): on the page and in the row.
    test('the upload form shows on narrow phone screens and fits them', async ({ page }) => {
      await loginAs(page, 'siteAdmin')
      for (const width of [360, 390]) {
        await page.setViewportSize({ width, height: 800 })
        for (const url of [`${BASE}/ares-upload`, `${BASE}/manage?open=upload`]) {
          await page.goto(url)
          // The page's own heading, or the Manage row's disclosure button.
          const title = 'Upload lesson plans, presentations and documents'
          await expect(
            page
              .getByRole('heading', { name: title })
              .or(page.getByRole('button', { name: title, exact: true }))
              .first(),
          ).toBeVisible()
          await expect(page.getByText(/wider screen/)).toHaveCount(0)
          await expect(page.getByLabel('Files', { exact: true })).toBeVisible()
          await expect(page.getByLabel('Folder', { exact: true })).toBeHidden()
          await expect(page.locator('.ares-upload__drop')).toBeHidden()
          await expect(page.getByRole('button', { name: 'Upload and review' })).toBeVisible()
          await expect
            .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
            .toBe(width)
        }
      }
    })

    test('the subjects table fits phones and shows ticks without edit controls', async ({
      page,
    }) => {
      await loginAs(page, 'siteAdmin')
      const subject = await fx.payload.create({
        collection: 'subjects',
        data: { name: `${MARK} Environmental Science and Conservation` },
      })
      for (const width of [360, 390]) {
        await page.setViewportSize({ width, height: 800 })
        await page.goto(`${BASE}/manage?open=curriculum`)
        const table = grid(page).getByRole('table', { name: 'Subjects and grades' })
        await expect(table.getByRole('columnheader', { name: 'Grade', exact: true })).toBeVisible()
        await expect(table.getByRole('columnheader', { name: '12', exact: true })).toBeVisible()
        await expect(table.getByRole('columnheader', { name: '11', exact: true })).toBeHidden()
        const name = table.getByRole('rowheader', { name: subject.name, exact: true })
        await expect(name).toBeVisible()
        await expect(name).toHaveCSS('overflow-wrap', 'normal')
        expect(
          await name.evaluate((cell) => {
            const text = document.createRange()
            text.selectNodeContents(cell)
            const bounds = cell.getBoundingClientRect()
            return Array.from(text.getClientRects()).every((rect) => rect.right <= bounds.right)
          }),
        ).toBe(true)
        await expect(
          table
            .getByRole('row')
            .filter({
              has: page.getByRole('rowheader', { name: `${MARK}Biology`, exact: true }),
            })
            .getByText('✓', { exact: true })
            // Another test may have ticked a grade with no lesson plans, which a phone hides.
            .filter({ visible: true })
            .first(),
        ).toBeVisible()
        await expect(table.getByRole('checkbox')).toHaveCount(0)
        await expect(table.getByRole('button', { name: /^Edit / })).toHaveCount(0)
        await expect(grid(page).getByRole('button', { name: /^Add / })).toHaveCount(0)
        await expect(
          grid(page).getByText('To change this, open Manage on a computer.', { exact: true }),
        ).toBeVisible()
        await expect(
          grid(page).getByText(
            /Grade 11 (?:is|are) hidden here until (?:its|their) lesson plans arrive/,
          ),
        ).toBeVisible()
        await expect
          .poll(() => table.locator('..').evaluate((el) => el.scrollWidth <= el.clientWidth))
          .toBe(true)
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
          .toBe(width)
        await test.info().attach(`curriculum-${width}`, {
          body: await page.screenshot({ fullPage: true }),
          contentType: 'image/png',
        })
      }
    })

    test("unticking a used subject grade names the cascade, then shows the guard's refusal", async ({
      page,
    }) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage?open=curriculum`)

      const cell = page.getByRole('checkbox', { name: `${MARK}Biology Grade 12` })
      await expect(cell).toBeChecked()

      // The fixture puts one editing-access holder and one Subject Administrator on this
      // subject-grade, so both halves of the consequence sentence are exercised. Shape only — the
      // grammar is pinned in tests/unit/subjectGradeDelete.spec.ts.
      const prompt = await acceptConfirmation(page, () => cell.click())
      expect(prompt).toContain('editing access')
      expect(prompt).toContain('demoted')
      expect(prompt).toContain('This cannot be undone.')

      // The delete FAILS on the content guard (the fixture plan uses it), and its 409 text — not a
      // generic failure — is what the grid shows, including the actionable path.
      await expect(gridError(page)).toContainText('still use this subject grade')
      await expect(gridError(page)).toContainText(
        'Manage → Lesson plans → Delete a plan (all versions)',
      )
      // Still ticked: a refused delete must not look like a successful one.
      await expect(cell).toBeChecked()
    })

    test('ticking an unused cell creates the subject grade; unticking removes it', async ({
      page,
    }) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage?open=curriculum`)

      // "+ Grade" offers only Grade 1–9: Grades 10, 11 and 12 always have columns (#980), so they are
      // never offered here, and the grid's answer to a duplicate is that the column is already there.
      const gradeSelect = grid(page).getByRole('combobox', { name: 'New grade', exact: true })
      const addGrade = grid(page).getByRole('button', { name: 'Add grade' })
      await expect(gradeSelect).toHaveValue('')
      await expect(addGrade).toBeDisabled()
      const options = gradeSelect.locator('option')
      const offered = await options.allTextContents()
      expect(offered[0]).toBe('Choose a grade')
      expect(offered.length).toBeGreaterThan(1)
      for (const label of offered.slice(1)) expect(label).toMatch(/^Grade [1-9]$/)

      const grade = (await options.nth(1).getAttribute('value'))!
      await gradeSelect.selectOption(grade)
      await addGrade.click()
      await expect(gradeSelect.locator(`option[value="${grade}"]`)).toHaveCount(0)
      // `exact`: role names match by substring, so "Grade 1" would also find the fixture's Grade 12.
      const cell = page.getByRole('checkbox', {
        name: `${MARK}Biology Grade ${grade}`,
        exact: true,
      })
      await expect(cell).not.toBeChecked()

      await cell.click()
      await expect(cell).toBeChecked()
      await expect(gridError(page)).toHaveCount(0)

      // Nothing uses it, so the delete goes through after the confirmation.
      await acceptConfirmation(page, () => cell.click())
      await expect(cell).not.toBeChecked()
    })

    test('a subject that still has grades ticked says which boxes to untick, and is not deleted', async ({
      page,
    }) => {
      await loginAs(page, 'siteAdmin')
      await page.goto(`${BASE}/manage?open=curriculum`)

      await page.getByRole('button', { name: `Edit ${MARK}Biology`, exact: true }).click()
      const remove = page.getByRole('button', { name: `Delete ${MARK}Biology`, exact: true })
      await expect(remove).toBeVisible()
      const deletes: string[] = []
      page.on('request', (request) => {
        if (request.method() === 'DELETE' && request.url().includes('/api/subjects/')) {
          deletes.push(request.url())
        }
      })
      // Refused in the panel before any confirmation or request: no dialog opens, and no DELETE is sent.
      await remove.click()
      await expect(gridError(page)).toContainText(`${MARK}Biology still has Grade`)
      await expect(gridError(page)).toContainText('Then choose Delete again.')
      await expect(page.getByRole('checkbox', { name: `${MARK}Biology Grade 12` })).toBeChecked()
      await expect(remove).toBeVisible()
      expect(deletes).toEqual([])
    })
  })

  /**
   * D4 — display-name editing lives in the avatar menu, not a "My Account" accordion: Manage is
   * unreachable by plain Teachers, so account self-service placed there would be invisible to most
   * users. Driven here as a Teacher with editing access to prove it is not Site-Admin-only.
   */
  test('a user can change their own display name from the avatar menu', async ({ page }) => {
    await loginAs(page, 'editor')
    await page.goto(`${BASE}/manage`)

    // ⚑ WAIT FOR THE ACCORDION'S MOUNT SCRUB BEFORE TOUCHING THE MENU, and note that this role is the
    // only one that has a scrub to wait for. `initialOpen` opens Lesson plans and Your saved
    // versions when the two document sections are all the caller can see. A bare `/manage` rewrites the address bar to
    // `?open=plans,plans.mine` shortly after load, while a Site Admin (several panels) gets `[]`
    // and no rewrite at all.
    //
    // ⚑ THE ID APPEARS HERE AS A REGEX, so a grep for the quoted form will not find it. Retiring a
    // panel id means sweeping for the bare word, not `'the quoted one'`.
    //
    // Playwright counts that `history.replaceState` as a navigation. Clicking the avatar menu inside
    // the window where it lands tore the dropdown's client state down mid-interaction, and the
    // 'Change display name' button never reappeared: 30s timeout, on the merge-to-main run for #239
    // (`01417e4`) — green on that PR's own run minutes earlier, which is how a timing race presents.
    //
    // This asserts the product's intended behaviour rather than sleeping through it: the URL SHOULD
    // become `?open=plans,plans.mine` for this role (the first-child rule, Proposal B 2026-10-22; it
    // was `plans.versions` until then), so waiting for it is both the fix and a check.
    await expect(page).toHaveURL(/[?&]open=plans%2Cplans\.mine/)

    const newName = `${MARK}renamed`

    await page.getByRole('button', { name: /Account menu/ }).click()
    await page.getByRole('button', { name: 'Change display name' }).click()

    // Cancel is a real reset, not merely a mode switch: stale draft text and validation errors must
    // not return when the form is reopened inside the still-mounted dropdown.
    await page.getByLabel('Display name').fill('')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.locator('.user-menu__edit-error')).toContainText('Enter a display name')
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Change display name' }).click()
    await expect(page.getByLabel('Display name')).toHaveValue(`${MARK}editor`)
    await expect(page.locator('.user-menu__edit-error')).toHaveCount(0)

    await page.getByLabel('Display name').fill(newName)
    // Saving reloads the document. Register the load wait before clicking so the next avatar
    // interaction cannot hit the old page and disappear during that reload.
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Save', exact: true }).click(),
    ])

    // ⚑ ASSERT THE NEW VALUE, not merely that the menu still renders. An earlier version of this test
    // checked only that the account button and dropdown were visible after saving — which is true
    // whether or not the PATCH did anything, so it would have passed against a no-op Save.
    //
    // The form's value is the observable that proves it: the avatar INITIALS are not, because every
    // fixture name shares the `ZZ_INT_…` MARK prefix, so `${MARK}editor` and `${MARK}renamed` derive
    // identical initials and the avatar looks the same either way.
    await page.getByRole('button', { name: /Account menu/ }).click()
    await page.getByRole('button', { name: 'Change display name' }).click()
    await expect(page.getByLabel('Display name')).toHaveValue(newName)

    // Restore, so this test does not rename a fixture the rest of the file identifies by name.
    await page.getByLabel('Display name').fill(`${MARK}editor`)
    // Saving reloads the document. Register the load wait before clicking so the next avatar
    // interaction cannot hit the old page and disappear during that reload.
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Save', exact: true }).click(),
    ])
    await page.getByRole('button', { name: /Account menu/ }).click()
    await page.getByRole('button', { name: 'Change display name' }).click()
    await expect(page.getByLabel('Display name')).toHaveValue(`${MARK}editor`)
  })
})
