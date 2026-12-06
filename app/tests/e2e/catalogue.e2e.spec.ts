/**
 * Catalogue coverage (`/` — the browse page every role shares, `app/(frontend)/page.tsx`), which had
 * NONE before this. Runs exactly like `manage.e2e.spec.ts` — see its header.
 *
 * ⚑ Written BEFORE the `depth: 0` perf rewrite of that page, which is the point: the rewrite turns every
 * populated relationship into a bare id, and a naive version degrades SILENTLY. `subjectName` falls back
 * to 'Unknown subject', `grade` to null, and `canEdit` to site-admin-only. Nothing throws.
 *
 * `canEdit` is the one worth stating: it fails CLOSED, so a broken lookup removes a teacher with editing access's edit
 * affordance while a Teacher's view still looks perfect — which is why the load-bearing assertion is the
 * EDITOR case, and why the Teacher case is not evidence on its own (it passes against broken code).
 *
 * Full rationale and measurements: DECISIONS 2026-08-04 (late).
 */
import { test, expect, type Page } from '@playwright/test'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { storeDeckSpec } from '../../src/decks/storage'
import { subjectGradeLabel } from '../../src/lib/substrand'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const pilotSpec = pilotDeckSpec()

/** The fixture's sub-strand name — `minimalBundleContent()` sets `meta.substrand_name`. */
const ROW_NAME = `${MARK}Sub-strand`
const PINNED_SEMVER = '1.1.0'

let fx: RoleFixture

/** This run's row, located by its MARK-tagged sub-strand name. */
const rowFor = (page: Page) => page.locator('.substrand-row', { hasText: ROW_NAME })

test.describe('Catalogue (/)', () => {
  test.beforeAll(async () => {
    fx = await setupRoleFixture()
  })

  test.afterAll(async () => {
    await fx?.teardown()
  })

  test('row renders with its two-hop subject/grade heading, label and lesson count; Teacher gets no edit affordance', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')

    // The heading carries subject.name (two hops from the version) AND the grade (one hop), so this one
    // assertion covers both. Built with the SAME helper the page uses, rather than a hand-written
    // "<name> · Grade <n>" — that format has one owner (lib/substrand.ts) precisely so a separator
    // change cannot make a test disagree with the product.
    const heading = subjectGradeLabel(fx.subject.name, fx.subjectGrade.grade)
    await expect(page.locator('.sg-head', { hasText: heading })).toBeVisible()

    const row = rowFor(page)
    await expect(row).toHaveCount(1)
    await expect(row.locator('.substrand-name')).toContainText(ROW_NAME)
    // `lessons: { id: true }` yields the count via length — minimalBundleContent() seeds exactly one.
    await expect(row.locator('.substrand-count')).toContainText('1 lesson')
    // A Teacher has no edit grant, so the versions slot is absent. Asserted here rather than in its own
    // test because it needs the same session and the same row — and on its own it proves nothing.
    await expect(row.locator('.substrand-versions')).toHaveCount(0)
  })

  test('canEdit: a teacher with editing access gets the edit affordance on their subject-grade', async ({
    page,
  }) => {
    await loginAs(page, fx, 'editor')
    await expect(rowFor(page)).toHaveCount(1)
    await expect(rowFor(page).locator('.substrand-versions')).toHaveCount(1)
  })

  test('a favourite on a NON-Official version renders as a pinned pseudo-row', async ({ page }) => {
    // A second version on the fixture plan, deliberately NOT the Official pointer, plus the teacher's
    // favourite on it — the only way a pinned pseudo-row exists (§10 / PR ②).
    const pinned = await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: PINNED_SEMVER,
        title: `${MARK}Plan v${PINNED_SEMVER}`,
        ...minimalBundleContent(),
      } as never,
      overrideAccess: true,
    })
    await fx.payload.create({
      collection: 'favorites',
      data: { user: fx.users.teacher.id, version: pinned.id },
      overrideAccess: true,
    })

    await loginAs(page, fx, 'teacher')
    // Favorites have their own view since the 2026-11-10 interface refinement.
    await page.getByRole('button', { name: 'My favorites', exact: true }).click()
    const pinnedRow = page.locator('.substrand-row', {
      hasText: `v${PINNED_SEMVER} (pinned)`,
    })
    await expect(pinnedRow).toHaveCount(1)
    await expect(pinnedRow.locator('.substrand-name')).toContainText(ROW_NAME)
    await expect(pinnedRow.locator('a.substrand-link')).toHaveAttribute(
      'href',
      `/lessons/${fx.plan.id}?version=${pinned.id}`,
    )
  })

  // Runs after the pinned-favorite test, which gave the fixture plan a second version: the version
  // controls now have a real choice, so this is the case where the gate matters.
  test('lesson page: a plain Teacher sees Details only; a teacher with editing access sees Versions & details', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    const teacherDetails = page.locator('details.lesson-details')
    await expect(teacherDetails.locator('summary')).toHaveText('Details')
    await teacherDetails.locator('summary').click()
    await expect(teacherDetails.getByText('Saved by')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Compare', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /versions/ })).toHaveCount(0)

    await page.context().clearCookies()
    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    const editorDetails = page.locator('details.lesson-details')
    await expect(editorDetails.locator('summary')).toHaveText('Versions & details')
    await editorDetails.locator('summary').click()
    await expect(editorDetails.getByRole('link', { name: 'Compare', exact: true })).toBeVisible()
  })

  test('a long subject name never widens the page on a phone, in either view', async ({ page }) => {
    // The fixture subject is `${MARK}Biology` (50+ characters), longer than any real subject such as
    // "Computer Science and Information Technology". The native select sizes to its longest option,
    // so without a width cap the filter row pushed the page sideways even with All subjects chosen.
    expect(fx.subject.name.length).toBeGreaterThan(45)
    await page.setViewportSize({ width: 320, height: 800 })
    await loginAs(page, fx, 'teacher')
    const select = page.locator('.filter-group--subject select')
    await expect(select).toHaveValue('')
    await expect(select.locator('option', { hasText: fx.subject.name })).toHaveCount(1)
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 800 })
      for (const view of ['All lesson plans', 'My favorites']) {
        await page.getByRole('button', { name: view, exact: true }).click()
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(overflow, `${view} at ${width}px`).toBe(0)
      }
    }
  })

  test('phone portrait: no Request editing access, PDF and Share share one row; landscape keeps it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    const request = page.getByRole('button', { name: 'Request editing access' })
    const pdf = page.getByRole('button', { name: 'PDF', exact: true })
    const share = page.getByRole('button', { name: /^Share/ })
    await expect(pdf).toBeVisible()
    await expect(share).toBeVisible()
    await expect(request).toBeHidden()
    const [p, s] = [await pdf.boundingBox(), await share.boundingBox()]
    expect(Math.abs(p!.y - s!.y), 'PDF and Share on one row').toBeLessThan(4)

    await page.setViewportSize({ width: 844, height: 390 })
    await expect(request).toBeVisible()
  })

  // Issue 621: compact controls are one size at every width and orientation, and the Share menu is
  // ~312px, inside both screen edges, aligned with its trigger, with each document's buttons in a
  // right-aligned column beside its label. The editor's action row is longer, so it covers a wrapped
  // bar too; the editor also gets the catalogue's compact versions chip.
  test('compact controls stay 26px and the Share menu fits beside its trigger at every width', async ({
    page,
  }) => {
    const sizes = [
      { width: 320, height: 640 },
      { width: 390, height: 844 },
      { width: 844, height: 390 }, // phone landscape
      { width: 1280, height: 800 },
    ]
    for (const role of ['teacher', 'editor'] as const) {
      await page.context().clearCookies()
      await loginAs(page, fx, role)
      for (const size of sizes) {
        const at = `${role} at ${size.width}×${size.height}`
        await page.setViewportSize(size)

        await page.goto(`${BASE}/`)
        const compacts = rowFor(page).locator('.btn.btn--compact')
        await expect(compacts.first()).toBeVisible()
        if (role === 'editor')
          await expect(rowFor(page).locator('.substrand-versions .btn')).toBeVisible()
        for (const box of await compacts.evaluateAll((els) =>
          els
            .filter((el) => el.getClientRects().length > 0)
            .map((el) => el.getBoundingClientRect().height),
        )) {
          expect(box, `catalogue compact control, ${at}`).toBeCloseTo(26, 0)
        }

        await page.goto(`${BASE}/lessons/${fx.plan.id}`)
        const share = page.getByRole('button', { name: 'Share ▾' })
        // The full-size trigger keeps its size: 38px, and the 44px touch target on a ≤640px screen.
        const shareBox = (await share.boundingBox())!
        expect(shareBox.height, `Share trigger, ${at}`).toBeCloseTo(size.width <= 640 ? 44 : 38, 0)
        await share.click()
        const menu = page.locator('.share-menu')
        await expect(menu).toBeVisible()
        const m = (await menu.boundingBox())!
        expect(m.x, `menu left edge, ${at}`).toBeGreaterThanOrEqual(0)
        expect(m.x + m.width, `menu right edge, ${at}`).toBeLessThanOrEqual(size.width)
        expect(m.width, `menu width, ${at}`).toBeCloseTo(Math.min(312, size.width - 32), 0)
        const rightward = (await menu.getAttribute('class'))!.includes('share-menu--rightward')
        if (rightward) expect(m.x, `menu left-aligned to Share, ${at}`).toBeCloseTo(shareBox.x, 0)
        else
          expect(m.x + m.width, `menu right-aligned to Share, ${at}`).toBeCloseTo(
            shareBox.x + shareBox.width,
            0,
          )

        const rows = menu.locator('.doc-strip-item')
        await expect(rows.filter({ hasText: 'Teacher Key' })).toHaveCount(1)
        for (const row of await rows.all()) {
          const [r, label, buttons] = await Promise.all([
            row.boundingBox(),
            row.locator('.doc-strip-label').boundingBox(),
            row.locator('.doc-buttons').boundingBox(),
          ])
          const name = `${await row.locator('.doc-strip-label').innerText()}, ${at}`
          expect(buttons!.x, `buttons beside the label: ${name}`).toBeGreaterThanOrEqual(
            label!.x + label!.width - 1,
          )
          expect(buttons!.x + buttons!.width, `buttons right-aligned: ${name}`).toBeCloseTo(
            r!.x + r!.width,
            0,
          )
          for (const h of await row
            .locator('.btn')
            .evaluateAll((els) =>
              els
                .filter((el) => el.getClientRects().length > 0)
                .map((el) => el.getBoundingClientRect().height),
            )) {
            expect(h, `Share compact button: ${name}`).toBeCloseTo(26, 0)
          }
        }
        // Word downloads keep their phone-width rule.
        await expect(menu.getByRole('button', { name: 'Word', exact: true }).first()).toBeVisible({
          visible: size.width > 640,
        })
        await page.keyboard.press('Escape')
      }
    }
  })

  test('phone header keeps the avatar at the right edge and Manage actions keep their row gap', async ({
    page,
  }) => {
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      // Sign out first: /login sends a signed-in user away, so a second loginAs on this page
      // would wait forever for the email field.
      await page.context().clearCookies()
      await loginAs(page, fx, 'teacher')

      for (const path of ['/', `/lessons/${fx.plan.id}`]) {
        await page.goto(`${BASE}${path}`)
        const header = page.locator('.app-header')
        const nav = header.locator('.app-nav')
        const menu = nav.locator('.user-menu')
        const [headerBox, navBox, menuBox, headerStyle] = await Promise.all([
          header.boundingBox(),
          nav.boundingBox(),
          menu.boundingBox(),
          header.evaluate((el) => {
            const style = getComputedStyle(el)
            return {
              paddingLeft: style.paddingLeft,
              paddingRight: style.paddingRight,
              flexDirection: style.flexDirection,
            }
          }),
        ])
        expect(menuBox).not.toBeNull()
        expect(navBox).not.toBeNull()
        const headerInnerRight =
          headerBox!.x + headerBox!.width - parseFloat(headerStyle.paddingRight)
        expect(menuBox!.x + menuBox!.width).toBeCloseTo(headerInnerRight, 0)
        if (width <= 640) {
          expect(navBox!.x).toBeCloseTo(headerBox!.x + parseFloat(headerStyle.paddingLeft), 0)
          expect(navBox!.x + navBox!.width).toBeCloseTo(headerInnerRight, 0)
        } else {
          expect(headerStyle.flexDirection).toBe('row')
        }
      }

      await page.context().clearCookies()
      await loginAs(page, fx, 'siteAdmin')
      await page.goto(`${BASE}/admin?open=plans`)
      await expect(page.getByRole('button', { name: 'Lesson plans', exact: true })).toHaveAttribute(
        'aria-expanded',
        'true',
      )
      const header = page.locator('.lp-admin-header')
      const nav = header.locator('.app-nav')
      const menu = nav.locator('.user-menu')
      const [headerBox, navBox, menuBox, headerStyle] = await Promise.all([
        header.boundingBox(),
        nav.boundingBox(),
        menu.boundingBox(),
        header.evaluate((el) => {
          const style = getComputedStyle(el)
          return {
            paddingRight: style.paddingRight,
            flexDirection: style.flexDirection,
          }
        }),
      ])
      const headerInnerRight =
        headerBox!.x + headerBox!.width - parseFloat(headerStyle.paddingRight)
      expect(menuBox!.x + menuBox!.width).toBeCloseTo(headerInnerRight, 0)
      if (width <= 640) {
        expect(navBox!.x + navBox!.width).toBeCloseTo(headerInnerRight, 0)
      } else {
        expect(headerStyle.flexDirection).toBe('row')
      }

      const upload = page.getByRole('button', { name: 'Upload ARES files', exact: true })
      const supportingDocuments = page.getByRole('button', {
        name: 'Supporting documents',
        exact: true,
      })
      await expect(upload).toBeVisible()
      await expect(supportingDocuments).toBeVisible()
      // Supporting documents sits above Upload ARES files, which is directly above System.
      const [first, second] = await Promise.all([
        supportingDocuments.boundingBox(),
        upload.boundingBox(),
      ])
      expect(first!.y + first!.height).toBeLessThan(second!.y)
      for (const row of [first!, second!]) {
        expect(row.x).toBeGreaterThanOrEqual(0)
        expect(row.x + row.width).toBeLessThanOrEqual(width)
      }
      await supportingDocuments.click()
      await expect(
        page.getByRole('link', { name: 'View and delete supporting documents' }),
      ).toBeVisible()
    }
  })

  test('lesson page lists both slide downloads when the lesson has an Official deck', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    await page.getByRole('button', { name: /^Share/ }).click()
    await expect(page.getByText('Presentation · Lesson 1', { exact: true })).toHaveCount(0)

    const deck = await fx.payload.create({
      collection: 'decks',
      data: {
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: '99.1',
        lessonNumber: 1,
        title: `${MARK}Slides`,
        importFingerprint: 'pilot',
      },
    })
    const version = await fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.0',
        spec: storeDeckSpec(pilotSpec),
      } as never,
    })
    await fx.payload.update({
      collection: 'decks',
      id: deck.id,
      data: { officialVersion: version.id },
    })

    await page.reload()
    await page.getByRole('button', { name: /^Share/ }).click()
    await expect(page.getByText('Presentation · Lesson 1', { exact: true })).toBeVisible()
    for (const [label, kind] of [
      ['PowerPoint', 'pptx'],
      ['PDF', 'pdf'],
    ]) {
      const link = page.getByRole('link', { name: `Download Lesson 1 presentation as ${label}` })
      await expect(link).toHaveAttribute(
        'href',
        `/api/decks/${deck.id}/download?planVersion=${fx.version.id}&deckVersion=${version.id}&as=${kind}`,
      )
    }
    await expect(
      page.getByRole('link', { name: 'Download Lesson 1 teacher aids as a ZIP' }),
    ).toHaveCount(0)
  })
})
