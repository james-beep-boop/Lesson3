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
import { readFile } from 'node:fs/promises'

import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { login } from '../helpers/httpWire'
import { importDocuments } from '../helpers/importDocuments'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { storeDeckSpec } from '../../src/decks/storage'
import { subjectGradeLabel } from '../../src/lib/substrand'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { fetchedDownload } from '../helpers/fetchedDownload'
import { expectPresentationDownloadRequest } from '../helpers/presentationDownload'

const pilotSpec = pilotDeckSpec()

/** The fixture's sub-strand name — `minimalBundleContent()` sets `meta.substrand_name`. */
const ROW_NAME = `${MARK}Sub-strand`
const PINNED_SEMVER = '1.1.0'

let fx: RoleFixture

/** This run's row, located by its MARK-tagged sub-strand name. */
const rowFor = (page: Page) => page.locator('.substrand-row', { hasText: ROW_NAME })
const strandFor = (page: Page) => page.locator('.strand-section').filter({ has: rowFor(page) })

async function addSubstrand(id: string, name: string, subjectGrade = fx.subjectGrade) {
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}${name}`, subjectGrade: subjectGrade.id },
  })
  const content = minimalBundleContent()
  const version = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      lessonPlan: plan.id,
      subjectGrade: subjectGrade.id,
      semver: '1.0.0',
      title: `${MARK}${name}`,
      meta: { ...content.meta, grade: subjectGrade.grade, substrand_id: id, substrand_name: name },
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: version.id },
  })
}

test.describe('Catalogue (/)', () => {
  test.beforeAll(async () => {
    fx = await setupRoleFixture()
  })

  test.afterAll(async () => {
    await fx?.teardown()
  })

  test('strand headings show counts when closed and remember open strands through filters and reloads', async ({
    page,
  }) => {
    await addSubstrand('99.2', 'Variation and selection')
    await addSubstrand('98.1', 'Structure of cells')
    await loginAs(page, fx, 'teacher')

    const heading = subjectGradeLabel(fx.subject.name, fx.subjectGrade.grade)
    const group = page.locator('.sg-section', {
      has: page.getByRole('heading', { name: heading, exact: true }),
    })
    const strand = strandFor(page)
    const summary = strand.locator('summary.strand-head')
    const other = group.locator('.strand-section').filter({ hasText: 'Structure of cells' })
    const storageKey = `lesson3:catalogue-strand:${JSON.stringify([`${fx.subject.name}::${fx.subjectGrade.grade}`, 'n99'])}`
    const savedOpen = () => page.evaluate((key) => localStorage.getItem(key), storageKey)
    await expect(group.locator('summary.strand-head')).toHaveText(
      ['Strand 98 · 1 sub-strand', 'Strand 99 · 2 sub-strands'],
      { useInnerText: true },
    )
    await expect(page.locator('.substrand-row:visible')).toHaveCount(0)

    await summary.click()
    await expect(rowFor(page)).toBeVisible()
    await expect(strand.getByText('Variation and selection')).toBeVisible()
    await expect(summary.locator('.strand-head__count')).toBeHidden()
    await expect(other.locator('.substrand-row')).toBeHidden()
    await expect.poll(savedOpen).toBe('1')

    const subjectFilter = page.locator('.filter-group--subject select')
    await subjectFilter.selectOption(fx.subject.name)
    await expect(rowFor(page)).toBeVisible()
    await page.getByRole('checkbox', { name: '11', exact: true }).check()
    await expect(group).toHaveCount(0)
    await page.getByRole('checkbox', { name: 'All', exact: true }).check()
    await expect(rowFor(page)).toBeVisible()
    await expect(other.locator('.substrand-row')).toBeHidden()
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('subject') === fx.subject.name && !url.searchParams.has('grade'),
    )

    await page.reload()
    await expect(rowFor(page)).toBeVisible()
    await expect(other.locator('.substrand-row')).toBeHidden()
    await summary.click()
    await expect(summary.getByText('· 2 sub-strands')).toBeVisible()
    await expect.poll(savedOpen).toBeNull()
    await page.reload()
    await expect(group.locator('summary.strand-head')).toHaveCount(2)
    await expect(group.locator('.substrand-row:visible')).toHaveCount(0)
  })

  test('search lists a match from a closed strand in the flat results', async ({ page }) => {
    await loginAs(page, fx, 'teacher')
    await expect(strandFor(page).locator('summary.strand-head')).toBeVisible()
    await expect(rowFor(page)).toBeHidden()

    await page.getByRole('searchbox', { name: 'Search lesson plans' }).fill(ROW_NAME)
    await expect(page.locator('.strand-section')).toHaveCount(0)
    await expect(rowFor(page).locator('a.substrand-link')).toBeVisible()
    await page.getByRole('button', { name: 'Clear search' }).click()
    await expect(strandFor(page).locator('summary.strand-head')).toBeVisible()
    await expect(rowFor(page)).toBeHidden()

    // Issue 1058: a word only in a lesson title (`minimalBundleContent()`'s "Lesson One") finds the plan.
    await page.getByRole('searchbox', { name: 'Search lesson plans' }).fill('Lesson One')
    await expect(rowFor(page).locator('a.substrand-link')).toBeVisible()
  })

  test('a repeated search or token parameter uses the first search and asks for the emailed link', async ({
    page,
  }) => {
    // Issue 1069: Next.js gives an array for a repeated parameter, which used to show the error page.
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/?q=${encodeURIComponent(ROW_NAME)}&q=no-such-plan`)
    await expect(page.getByRole('searchbox', { name: 'Search lesson plans' })).toHaveValue(ROW_NAME)
    await expect(rowFor(page).locator('a.substrand-link')).toBeVisible()

    await page.goto(`${BASE}/reset-password?token=a&token=b`)
    await expect(page.getByText('This page needs the link from your reset email.')).toBeVisible()
    await page.goto(`${BASE}/verify-email?token=a&token=b`)
    await expect(
      page.getByText('This page needs the link from your verification email.'),
    ).toBeVisible()
  })

  test('strands can still be opened and closed when browser storage is blocked', async ({
    page,
  }) => {
    await page.addInitScript(() =>
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new DOMException('Storage is blocked', 'SecurityError')
        },
      }),
    )
    await loginAs(page, fx, 'teacher')

    const summary = strandFor(page).locator('summary.strand-head')
    await expect(summary).toBeVisible()
    await expect(rowFor(page)).toBeHidden()
    await summary.click()
    await expect(rowFor(page)).toBeVisible()
    await summary.click()
    await expect(rowFor(page)).toBeHidden()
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

    await strandFor(page).locator('summary.strand-head').click()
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
    await strandFor(page).locator('summary.strand-head').click()
    await expect(rowFor(page)).toHaveCount(1)
    await expect(rowFor(page).locator('.substrand-versions')).toHaveCount(1)
  })

  test('a favourite on a NON-Official version renders as a pinned pseudo-row', async ({ page }) => {
    // A second version on the fixture plan, plus the favorite of a Teacher with editing access.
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
      data: { user: fx.users.editor.id, version: pinned.id },
      overrideAccess: true,
    })

    await loginAs(page, fx, 'editor')
    // Favorites have their own view since the 2026-11-10 interface refinement.
    await page.getByRole('button', { name: 'My favourites', exact: true }).click()
    const pinnedRow = page.locator('.substrand-row', {
      hasText: `v${PINNED_SEMVER} (pinned)`,
    })
    await expect(page.locator('.strand-section')).toHaveCount(0)
    await expect(pinnedRow).toBeVisible()
    await expect(pinnedRow).toHaveCount(1)
    await expect(pinnedRow.locator('.substrand-name')).toContainText(ROW_NAME)
    await expect(pinnedRow.locator('a.substrand-link')).toHaveAttribute(
      'href',
      `/lessons/${fx.plan.id}?version=${pinned.id}`,
    )
  })

  // Runs after the pinned-favorite test, which gave the fixture plan a second version: the version
  // controls now have a real choice, so this is the case where the gate matters.
  test('lesson page: a plain Teacher sees no version controls under Versions & details; a teacher with editing access does', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    const teacherDetails = page.locator('details.lesson-details')
    await expect(teacherDetails.locator('summary')).toHaveText('Versions & details')
    await teacherDetails.locator('summary').click()
    await expect(teacherDetails.locator('dt')).toHaveText(['Last updated', 'Lessons'])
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
      for (const view of ['All subjects', 'My favourites']) {
        await page.getByRole('button', { name: view, exact: true }).click()
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(overflow, `${view} at ${width}px`).toBe(0)
      }
    }
  })

  test('on a phone PDF and More share one row and the editing request stays below the lessons', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    const request = page.locator('.doc-disclosures + .lesson-editing-request').getByRole('button', {
      name: 'Ask for editing access',
    })
    const pdf = page.getByRole('button', { name: 'PDF', exact: true })
    const more = page.getByRole('button', { name: 'More ▾' })
    await expect(pdf).toBeVisible()
    await expect(more).toBeVisible()
    await expect(request).toBeVisible()
    const [p, m] = [await pdf.boundingBox(), await more.boundingBox()]
    expect(Math.abs(p!.y - m!.y), 'PDF and More on one row').toBeLessThan(4)

    await page.setViewportSize({ width: 844, height: 390 })
    await expect(request).toBeVisible()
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
      // The editors' own copy of the top bar, then Manage's (the site's, issue 1116).
      for (const [address, selector] of [
        [`/admin/collections/lesson-bundle-versions/${fx.version.id}`, '.lp-admin-header'],
        ['/manage?open=plans', '.app-header'],
      ] as const) {
        await page.goto(`${BASE}${address}`)
        const header = page.locator(selector).filter({ has: page.locator('.app-nav') })
        await expect(header).toBeVisible()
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
      }
      await expect(page.getByRole('button', { name: 'Lesson plans', exact: true })).toHaveAttribute(
        'aria-expanded',
        'true',
      )

      const upload = page.getByRole('button', {
        name: 'Upload lesson plans, presentations and documents',
        exact: true,
      })
      const supportingDocuments = page.getByRole('button', {
        name: 'Clean up documents',
        exact: true,
      })
      await expect(upload).toBeVisible()
      await expect(supportingDocuments).toBeVisible()
      // Upload is the first box under Lesson Materials; Clean up documents comes after it (issue 1142).
      const [first, second] = await Promise.all([
        upload.boundingBox(),
        supportingDocuments.boundingBox(),
      ])
      expect(first!.y + first!.height).toBeLessThan(second!.y)
      for (const row of [first!, second!]) {
        expect(row.x).toBeGreaterThanOrEqual(0)
        expect(row.x + row.width).toBeLessThanOrEqual(width)
      }
      await supportingDocuments.click()
      await expect(page.getByRole('button', { name: 'Find and delete a document' })).toBeVisible()
      await expect(page.locator('a[href="/admin/collections/supporting-files"]')).toHaveCount(0)
    }
  })

  test('lesson page lists the slide and teacher aids downloads when the lesson has an Official deck', async ({
    page,
  }) => {
    const lesson = page.locator('details[data-lesson="1"]')
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    await expect(lesson).toBeVisible()
    await expect(lesson.locator('.lesson-presentation-marker')).toHaveCount(0)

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
    await lesson.locator('summary').click()
    for (const [format, kind] of [
      ['PowerPoint', 'pptx'],
      ['PDF', 'pdf'],
    ]) {
      await expectPresentationDownloadRequest(
        page,
        page.getByRole('button', { name: `Download this presentation as ${format}`, exact: true }),
        `/api/decks/${deck.id}/download?planVersion=${fx.version.id}&deckVersion=${version.id}&as=${kind}`,
      )
    }
    await expect(page.getByRole('button', { name: 'Download teacher aids (.zip)' })).toBeVisible()
  })

  test('a teacher without saved subjects opens All subjects and can start the teaching list', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await loginAs(page, fx, 'teacher')
    await expect(page.getByRole('button', { name: 'All subjects' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByRole('combobox', { name: 'Subject' })).toBeVisible()
    await page.getByRole('button', { name: 'My subjects' }).click()
    await expect(page.getByText('Tell us what you teach to see your subjects first.')).toBeVisible()
    await expect(page.locator('.lp-views__count')).toHaveText('0 plans')
    await page.getByRole('link', { name: 'Tell us what you teach' }).click()
    await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
  })

  test('My subjects uses the saved grades and remembers the tab, with one row of tabs on phones', async ({
    page,
  }) => {
    const chemistry = await fx.payload.create({
      collection: 'subjects',
      data: { name: `${MARK}Chemistry` },
    })
    const [biology10, chemistry10] = await Promise.all(
      [fx.subject.id, chemistry.id].map((subject) =>
        fx.payload.create({ collection: 'subject-grades', data: { subject, grade: 10 } }),
      ),
    )
    await addSubstrand('1.1', `${MARK}Grade 10 cells`, biology10)
    await addSubstrand('1.1', `${MARK}Grade 10 reactions`, chemistry10)
    await fx.payload.update({
      collection: 'users',
      id: fx.users.teacher.id,
      data: { teaches: [biology10.id, chemistry10.id] },
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await loginAs(page, fx, 'teacher')

    const mySubjects = page.getByRole('button', { name: 'My subjects' })
    const allSubjects = page.getByRole('button', { name: 'All subjects' })
    const grades = page.getByRole('group', { name: 'Grades' })
    const subject = page.getByRole('combobox', { name: 'Subject' })
    const views = page.getByRole('group', { name: 'Show' }).getByRole('button')
    const headings = page.locator('.sg-head')
    const count = page.locator('.lp-views__count')
    const search = page.getByRole('searchbox', { name: 'Search lesson plans' })
    await expect(mySubjects).toHaveAttribute('aria-pressed', 'true')
    await expect(views).toHaveText(['My subjects', 'All subjects', 'My favourites'], {
      useInnerText: true,
    })
    await expect(headings).toHaveText([
      subjectGradeLabel(fx.subject.name, 10),
      subjectGradeLabel(chemistry.name, 10),
    ])
    await expect(count).toHaveText('2 plans')
    await expect(page.locator('.lp-teaching')).toHaveText(
      `Your subjects: ${fx.subject.name} Grade 10, ${chemistry.name} Grade 10 · Change`,
    )
    await expect(page.getByRole('link', { name: 'Change' })).toHaveAttribute(
      'href',
      '/what-i-teach',
    )
    await expect(subject).toHaveCount(0)
    await expect(grades).toHaveCount(0)
    await search.fill(`${MARK}Grade 10 reactions`)
    await expect(page.locator('.substrand-name')).toHaveCount(1)
    await expect(page.locator('.substrand-name')).toContainText(`${MARK}Grade 10 reactions`)
    await expect(count).toHaveText('1 plan')
    await search.fill('')

    await page.setViewportSize({ width: 360, height: 800 })
    await expect(views).toHaveText(['My subjects', 'All', 'Favourites'], { useInnerText: true })
    const boxes = await Promise.all((await views.all()).map((view) => view.boundingBox()))
    for (const box of boxes) {
      expect(box!.y).toBe(boxes[0]!.y)
      expect(box!.height).toBe(boxes[0]!.height)
    }
    expect(boxes.at(-1)!.x + boxes.at(-1)!.width).toBeLessThanOrEqual(360)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)

    await allSubjects.click()
    await expect(subject).toBeVisible()
    await expect(grades).toBeVisible()
    await expect(
      page.getByRole('heading', { name: subjectGradeLabel(fx.subject.name, 12) }),
    ).toBeVisible()
    const allCount = `${await page.locator('.substrand-row').count()} plans`
    await expect(count).toHaveText(allCount)

    // A bare catalogue request must render the remembered tab even before hydration.
    for (const [label, expectedCount] of [
      ['All subjects', allCount],
      ['My favourites', '0 plans'],
    ]) {
      const tab = page.getByRole('button', { name: label, exact: true })
      await tab.click()
      const response = await page.request.get(`${BASE}/`)
      expect(response.ok()).toBe(true)
      const firstRender = await page.evaluate(
        (html) => {
          const doc = new DOMParser().parseFromString(html, 'text/html')
          return {
            tab: doc
              .querySelector('.lp-views__option[aria-pressed="true"]')
              ?.getAttribute('aria-label'),
            subjectFilter: !!doc.querySelector('.filter-group--subject select'),
            gradeFilter: !!doc.querySelector('.filter-grades'),
            teachingLine: !!doc.querySelector('.lp-teaching'),
            count: doc.querySelector('.lp-views__count')?.textContent,
          }
        },
        await response.text(),
      )
      expect(firstRender).toEqual({
        tab: label,
        subjectFilter: true,
        gradeFilter: true,
        teachingLine: false,
        count: expectedCount,
      })
      await page.goto(BASE)
      await page.reload()
      await expect(tab).toHaveAttribute('aria-pressed', 'true')
      await expect(subject).toBeVisible()
    }
  })

  test('teachers find supporting downloads on the lesson page and teachers with editing access keep the disclosure', async ({
    page,
  }) => {
    // Upload through the app, then check the document as two different readers.
    test.slow()
    const prefix = `${MARK}Catalogue`
    const title = `${prefix}_L1_QuickCheck.pdf`
    const pdf = await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))
    const content = minimalBundleContent()
    const version = await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...content,
        meta: { ...content.meta, filePrefix: prefix },
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.2',
        title: `${MARK}Catalogue document plan`,
      } as never,
    })
    await fx.payload.update({
      collection: 'lesson-plans',
      id: fx.plan.id,
      data: { officialVersion: version.id },
    })
    const file = await importDocuments(
      fx.payload,
      await login(fx.users.siteAdmin.email, fx.password),
      [new File([new Uint8Array(pdf)], title, { type: 'application/pdf' })],
      title,
    )
    await page.setViewportSize({ width: 1280, height: 800 })
    await loginAs(page, fx, 'teacher')
    await page.getByRole('button', { name: 'All subjects' }).click()
    // Wait for the catalogue's debounced URL update before starting a Next.js navigation.
    await expect(page).toHaveURL(`${BASE}/?view=all`)
    await strandFor(page).locator('summary.strand-head').click()
    const row = rowFor(page)
    await expect(row.locator('summary', { hasText: 'Supporting documents' })).toHaveCount(0)
    await expect(row.getByRole('button', { name: 'PDF', exact: true })).toBeVisible()
    await expect(row.getByRole('button', { name: 'Word', exact: true })).toBeVisible()
    const lessonHref = `/lessons/${fx.plan.id}`
    await row.locator('a.substrand-link').click()
    await expect(page).toHaveURL(`${BASE}${lessonHref}`)
    await page.getByRole('button', { name: 'More ▾', exact: true }).click()
    const href = `/api/supporting-files/file/${encodeURIComponent(file.filename!)}`
    const saved = await fetchedDownload(
      page,
      page.getByRole('button', { name: title, exact: true }),
      href,
    )
    expect(saved.filename).toBe(title)
    expect(saved.bytes.equals(pdf)).toBe(true)

    await page.context().clearCookies()
    await loginAs(page, fx, 'editor')
    await page.getByRole('button', { name: 'All subjects' }).click()
    // The same browser remembers the strand opened before changing accounts.
    const disclosure = row.locator('summary', { hasText: 'Supporting documents' })
    await expect(disclosure).toBeVisible()
    await disclosure.click()
    await expect(row.getByRole('button', { name: title, exact: true })).toBeVisible()
  })

  test('Site Administrators keep the existing two views', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await loginAs(page, fx, 'siteAdmin')
    await expect(page.getByRole('group', { name: 'Show' }).getByRole('button')).toHaveText([
      'All lesson plans',
      'My favourites',
    ])
  })
})
