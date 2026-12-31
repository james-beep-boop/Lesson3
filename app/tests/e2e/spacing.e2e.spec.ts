import { test, expect, type Page } from '@playwright/test'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq } from 'payload'

import { storeDeckSpec } from '../../src/decks/storage'
import { RELEASE_FINGERPRINT_CONTEXT } from '../../src/fields/identity'
import { OFFICIAL_UPLOAD_CONTEXT } from '../../src/fields/officialChange'
import type { DeckVersion } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import { createTopicAs } from '../helpers/discussions'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import {
  createVersionFixture,
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

test.use({ viewport: { width: 390, height: 844 } })

let fx: RoleFixture
let topicId: number
let savedId: number
let presentationVersionId: number
let previousForumSetting: boolean | undefined

test.beforeAll(async () => {
  test.setTimeout(120_000)
  fx = await setupRoleFixture()
  const { payload, plan, subjectGrade, users, version } = fx
  const settings = await payload.findGlobal({ slug: 'system-settings' })
  previousForumSetting = settings.features?.forumEnabled ?? true
  await payload.updateGlobal({
    slug: 'system-settings',
    data: { features: { ...settings.features, forumEnabled: true } },
  })
  topicId = (await createTopicAs(payload, users.teacher)).id
  await payload.create({
    collection: 'messages',
    data: { sender: users.teacher.id, recipient: users.siteAdmin.id, body: `${MARK}Hello` },
  })

  const content = minimalBundleContent()
  const release = await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      meta: { ...content.meta, substrand_name: 'Cell structure' },
      lessons: [{ ...content.lessons[0], number: 1 }],
      title: version.title,
      lessonPlan: plan.id,
      subjectGrade: subjectGrade.id,
      semver: '2.0.0',
      sourceVersion: version.id,
    } as never,
    context: { [RELEASE_FINGERPRINT_CONTEXT]: `${MARK}spacing-release` },
  })
  await payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: release.id },
    context: { [OFFICIAL_UPLOAD_CONTEXT]: null },
  })
  const db = drizzleOf(payload)

  const save = (semver: string) =>
    createVersionFixture(payload, {
      planId: plan.id,
      subjectGradeId: subjectGrade.id,
      authorId: users.siteAdmin.id,
      semver,
    })
  savedId = (await save('2.0.1')).id
  const replaced = await save('1.0.1')
  await db.execute(
    sql`UPDATE lesson_bundle_versions SET replaced_at = now() WHERE id = ${replaced.id}`,
  )
  const admin = await createLocalReq({ user: { ...users.siteAdmin, collection: 'users' } }, payload)
  for (const semver of ['2.0.2', '2.0.3']) {
    const deleted = await save(semver)
    await payload.delete({ collection: 'lesson-bundle-versions', id: deleted.id, req: admin })
  }

  const deck = await payload.create({
    collection: 'decks',
    data: {
      title: `${MARK}Presentation`,
      lessonPlan: plan.id,
      subjectGrade: subjectGrade.id,
      substrandId: content.meta.substrand_id,
      lessonNumber: 1,
      importFingerprint: `${MARK}spacing-presentation`,
    },
  })
  const deckVersion = await payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: subjectGrade.id,
      semver: '1.0.0',
      spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
    },
  })
  presentationVersionId = deckVersion.id
  await payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: deckVersion.id },
  })
})

test.afterAll(async () => {
  if (!fx) return
  try {
    if (previousForumSetting !== undefined) {
      const settings = await fx.payload.findGlobal({ slug: 'system-settings' })
      await fx.payload.updateGlobal({
        slug: 'system-settings',
        data: { features: { ...settings.features, forumEnabled: previousForumSetting } },
      })
    }
  } finally {
    try {
      await fx.teardown()
    } finally {
      await drizzleOf(fx.payload).execute(
        sql`DELETE FROM recently_deleted WHERE subject_grade = ${fx.subjectGrade.id}`,
      )
    }
  }
})

for (const [width, padding] of [
  [1280, 20],
  [1920, 20],
  [390, 16],
] as const) {
  test(`each editor lines up with its toolbar at ${width}px, a presentation across the page`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await loginAs(page, fx, 'siteAdmin')

    const toolbar = page.locator('.lesson-controls-wrap')
    for (const [path, toolbarWidth, contentWidth, sections] of [
      [
        `lesson-bundle-versions/${fx.version.id}?edit=1`,
        1600,
        960,
        [
          '.document-fields__fields > .collapsible-field > .collapsible',
          '#field-lessons',
          '#field-finalExplanation .collapsible-field__collapsible',
          '#field-summaryTable .collapsible-field__collapsible',
        ],
      ],
      [`deck-versions/${presentationVersionId}`, 1720, 1720, ['.slide-editor']],
    ] as const) {
      await page.goto(`${BASE}/admin/collections/${path}`)
      await expect(toolbar).toBeVisible()
      await expect.soft(page.locator('.doc-tab')).toHaveCount(0)
      for (const selector of sections) await expect(page.locator(selector)).toBeVisible()

      // Read all edges in one frame, while Payload settles the panels' initial open/closed state.
      const { pageWidth, toolbarBox, sectionBoxes } = await toolbar.evaluate((el, selectors) => {
        const edges = (element: Element) => {
          const { left, right, top, bottom } = element.getBoundingClientRect()
          return { left, right, top, bottom }
        }
        return {
          pageWidth: document.documentElement.clientWidth,
          toolbarBox: edges(el),
          sectionBoxes: selectors.map((selector) => ({
            selector,
            ...edges(document.querySelector(selector)!),
          })),
        }
      }, sections)
      const toolbarInset = Math.max(0, (pageWidth - toolbarWidth) / 2) + padding
      expect
        .soft(Math.abs(toolbarBox.left - toolbarInset), 'toolbar left edge')
        .toBeLessThanOrEqual(1)
      expect
        .soft(Math.abs(toolbarBox.right - (pageWidth - toolbarInset)), 'toolbar right edge')
        .toBeLessThanOrEqual(1)

      // On phones the fields must align directly with the toolbar. Desktop fields stay centred, and a
      // presentation's take the whole page up to its own width (issue 1258).
      const fieldInset = Math.max(0, (pageWidth - contentWidth) / 2) + padding
      const fieldLeft = width === 390 ? toolbarBox.left : fieldInset
      const fieldRight = width === 390 ? toolbarBox.right : pageWidth - fieldInset
      let previousSectionBottom: number | undefined
      for (const { selector, left, right, top, bottom } of sectionBoxes) {
        expect.soft(Math.abs(left - fieldLeft), `${selector} left edge`).toBeLessThanOrEqual(1)
        expect.soft(Math.abs(right - fieldRight), `${selector} right edge`).toBeLessThanOrEqual(1)
        if (previousSectionBottom !== undefined) {
          expect.soft(top - previousSectionBottom, `gap before ${selector}`).toBeLessThanOrEqual(32)
        }
        previousSectionBottom = bottom
      }
    }
  })
}

async function expectHeadingGap(page: Page, nextSelector: string) {
  const header = page.locator('.page-heading')
  const next = page.locator(`.page-heading + ${nextSelector}`)
  await expect(next).toBeVisible()
  const lastAction = header.locator('.page-heading__actions :is(.btn, button)').last()
  const [headingBox, actionBox, nextBox] = await Promise.all([
    header.boundingBox(),
    (await lastAction.count()) ? lastAction.boundingBox() : Promise.resolve(null),
    next.boundingBox(),
  ])
  const gap = nextBox!.y - (headingBox!.y + headingBox!.height)
  expect.soft(gap, `space before ${nextSelector}`).toBeGreaterThanOrEqual(8)
  expect.soft(gap, `space before ${nextSelector}`).toBeLessThanOrEqual(24)
  if (actionBox) {
    expect.soft(nextBox!.y - (actionBox.y + actionBox.height)).toBeGreaterThanOrEqual(8)
  }
}

async function audit(page: Page, state: string) {
  await test.step(state, async () => {
    const collisions = await page.evaluate(async () => {
      await document.fonts.ready
      // Measure in reading order, before the sticky lesson toolbar covers scrolled content.
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
      const buttons = '.btn, button, summary, .doc-nav a, .share-menu a, .user-menu__item'
      const fields = 'input:not([type="hidden"]), select, textarea'
      const notices = '.disc-notice, [role="alert"], [role="status"], [role="note"]'
      // These layers intentionally float over the page. Compare their controls to each other.
      const layer = (el: Element) =>
        el.closest('.share-menu, .user-menu__dropdown, [role="dialog"]')
      const boxes = Array.from(document.querySelectorAll(`${buttons}, ${fields}, ${notices}`))
        .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
        .map((el) => ({ el, box: el.getBoundingClientRect(), layer: layer(el) }))
        .filter(({ box }) => box.width > 1 && box.height > 1)

      function intentional(a: Element, b: Element) {
        // Auth and catalogue search reserve part of the input for their built-in controls.
        if (a.matches('.pw-field__toggle') && b.matches('.pw-field__input')) {
          return a.parentElement === b.parentElement
        }
        if (a.matches('.lp-search__clear') && b.matches('.lp-search input')) {
          return a.parentElement === b.parentElement
        }
        // The Presentation trigger occupies the reserved right end of its own lesson summary.
        return (
          a.matches('.doc-disclosure-row > .presentation-menu > button') &&
          b.matches('.doc-disclosure__title') &&
          a.closest('.doc-disclosure-row') === b.closest('.doc-disclosure-row')
        )
      }

      const label = (el: Element) =>
        el.getAttribute('aria-label') ||
        el.textContent?.trim().slice(0, 70) ||
        el.outerHTML.slice(0, 90)
      const collisions = []
      for (const [index, a] of boxes.entries()) {
        for (const b of boxes.slice(index + 1)) {
          if (!a.el.matches(buttons) && !b.el.matches(buttons)) continue
          if (a.layer !== b.layer || a.el.contains(b.el) || b.el.contains(a.el)) continue
          const horizontal = Math.max(b.box.left - a.box.right, a.box.left - b.box.right)
          const vertical = Math.max(b.box.top - a.box.bottom, a.box.top - b.box.bottom)
          if (horizontal > 0 || vertical >= 4) continue
          if (intentional(a.el, b.el) || intentional(b.el, a.el)) continue
          collisions.push(`${label(a.el)} / ${label(b.el)} (${vertical.toFixed(1)}px vertically)`)
        }
      }
      return collisions
    })
    expect.soft(collisions, state).toEqual([])
  })
}

async function measurePageTitle(page: Page) {
  const heading = page.getByRole('main').getByRole('heading', { level: 1 })
  await expect(heading).toBeVisible()
  return heading.evaluate(async (element) => {
    await document.fonts.ready
    const box = element.getBoundingClientRect()
    const header = document.querySelector('.app-header')!.getBoundingClientRect()
    const line = getComputedStyle(element, '::after')
    const heading = element.closest('.page-heading')
    const content = heading?.nextElementSibling
    return {
      gap:
        heading && content
          ? content.getBoundingClientRect().top - heading.getBoundingClientRect().bottom
          : null,
      left: box.left,
      top: box.top - header.bottom,
      fontSize: getComputedStyle(element).fontSize,
      line: {
        content: line.content,
        display: line.display,
        width: parseFloat(line.width),
        height: line.height,
        radius: line.borderRadius,
        color: line.backgroundColor,
      },
    }
  })
}

for (const width of [1280, 390]) {
  test(`page titles match Lesson Plans at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width, height: 844 })
    await loginAs(page, fx, 'siteAdmin')
    const catalogue = await measurePageTitle(page)
    expect(catalogue.left).toBe(width === 390 ? 16 : 180)
    expect(catalogue.top).toBe(width === 390 ? 24 : 32)
    expect(catalogue.gap).toBeCloseTo(24, 0)
    expect(catalogue.line).toEqual({
      content: '""',
      display: 'block',
      width: expect.closeTo(48, 1),
      height: '4px',
      radius: '6px',
      color: 'rgb(242, 181, 68)',
    })

    for (const path of [
      `/lessons/${fx.plan.id}`,
      '/discuss',
      '/messages',
      '/guide',
      '/guide/technician',
      '/guide/edit-lesson-plan',
      '/guide/edit-presentation',
      '/ares-upload',
      '/manage',
      '/what-i-teach',
      '/setup',
      '/no-such-spacing-page',
    ]) {
      await test.step(path, async () => {
        const response = await page.goto(`${BASE}${path}`)
        expect(response?.status()).toBe(path === '/no-such-spacing-page' ? 404 : 200)
        const title = await measurePageTitle(page)
        expect(title.left).toBe(catalogue.left)
        expect(title.fontSize).toBe(catalogue.fontSize)
        expect(title.line).toEqual(catalogue.line)
        if (!path.startsWith('/lessons/')) {
          expect(title.top).toBe(catalogue.top)
          expect(title.gap).toBeCloseTo(24, 0)
        }
      })
    }
  })
}

/**
 * Every text field and dropdown on show, with its text size and height. A textarea's height is its rows.
 * `tall`: a box in the rows for adding people, 44px at every width, level with the row's Remove button
 * (`teacherSignInSheet.module.css`).
 */
const measureFields = (page: Page) =>
  page
    .locator(
      'main :is(input:not([type="checkbox"], [type="radio"], [type="file"], [type="hidden"]), select, textarea):visible',
    )
    .evaluateAll((fields) =>
      fields.map((field) => ({
        field: field.getAttribute('aria-label') || field.id || field.outerHTML.slice(0, 120),
        text: getComputedStyle(field).fontSize,
        height: field.matches('textarea') ? null : field.getBoundingClientRect().height,
        tall: field.closest('fieldset')?.querySelector('legend')?.textContent === 'Type them in',
      })),
    )

for (const width of [1280, 390]) {
  test(`text fields and dropdowns are one size at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width, height: 844 })
    await loginAs(page, fx, 'siteAdmin')

    const expectOneSize = async (name: string) => {
      const fields = await measureFields(page)
      expect(fields.length, `${name} has fields`).toBeGreaterThan(0)
      for (const { field, text, height, tall } of fields) {
        expect.soft(text, `${name}: text in ${field}`).toBe('16px')
        if (height === null) continue
        if (width === 390) expect.soft(height, `${name}: ${field}`).toBeGreaterThanOrEqual(44)
        else expect.soft(height, `${name}: ${field}`).toBeCloseTo(tall ? 44 : 38, 0)
      }
      expect
        .soft(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
          `${name} scrolls sideways`,
        )
        .toBeLessThanOrEqual(0)
      return fields
    }

    for (const [name, path] of [
      ['Lessons', '/'],
      ['Discuss', '/discuss'],
      ['Start a discussion', '/discuss/new'],
      ['Most discussed', '/discuss/most-discussed'],
      ['Most edited', '/discuss/most-edited'],
      ['Compare', `/lessons/${fx.plan.id}/compare?from=${savedId}`],
    ]) {
      await page.goto(`${BASE}${path}`)
      await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible()
      await expectOneSize(name)
    }

    await page.goto(`${BASE}/manage`)
    // Opening a section shows the closed ones inside it.
    const closed = page.locator('.lp-accordion__trigger[aria-expanded="false"]:visible')
    await expect(closed.first()).toBeVisible()
    while (await closed.count()) await closed.first().click()
    // Wait for sections that load their rows when opened.
    await page.waitForLoadState('networkidle')
    const manage = await expectOneSize('Manage')
    // Three rows to start with: first name, last name, email and password in each.
    expect(manage.filter(({ tall }) => tall)).toHaveLength(12)
  })
}

test('Save and Cancel for the display name look the same on a page and in the editor', async ({
  page,
}) => {
  await loginAs(page, fx, 'siteAdmin')
  const measure = async (path: string) => {
    await page.goto(`${BASE}${path}`)
    await page.getByRole('button', { name: /^Account menu/ }).click()
    await page.getByRole('button', { name: 'Change display name' }).click()
    const buttons = page.locator('.user-menu__edit-btn')
    await expect(buttons).toHaveText(['Save', 'Cancel'])
    return buttons.evaluateAll((all) =>
      all.map((button) => {
        const { width, height } = button.getBoundingClientRect()
        const { color, backgroundColor, borderColor, fontSize, fontWeight } =
          getComputedStyle(button)
        return { width, height, color, backgroundColor, borderColor, fontSize, fontWeight }
      }),
    )
  }
  const editor = `/admin/collections/lesson-bundle-versions/${fx.version.id}`

  for (const path of ['/', editor])
    for (const { width, height } of await measure(path)) {
      expect.soft(width, `${path} at 390px`).toBeGreaterThanOrEqual(44)
      expect.soft(height, `${path} at 390px`).toBeGreaterThanOrEqual(44)
    }

  await page.setViewportSize({ width: 1280, height: 844 })
  const onPage = await measure('/')
  expect(onPage[0].backgroundColor).not.toBe(onPage[1].backgroundColor)
  expect(await measure(editor)).toEqual(onPage)
})

test('phone spacing on the signed-out forms', async ({ page }) => {
  await page.goto(`${BASE}/login`)
  await expect(page.getByRole('tabpanel', { name: 'Sign in' })).toBeVisible()
  await audit(page, 'Sign in')
  await page.getByRole('tab', { name: 'Create an account' }).click()
  await expect(page.getByRole('tabpanel', { name: 'Create an account' })).toBeVisible()
  await audit(page, 'Create an account')

  await page.goto(`${BASE}/forgot-password`)
  await expect(page.getByRole('form', { name: 'Reset with a code' })).toBeVisible()
  await audit(page, 'Forgot password')
})

test('phone spacing on lesson plans, Discussions, Messages and the Guide', async ({ page }) => {
  test.setTimeout(120_000)
  await loginAs(page, fx, 'siteAdmin')
  const lessonPath = `/lessons/${fx.plan.id}`

  await page.goto(`${BASE}/?q=Cell%20structure`)
  const plan = page.locator('.substrand-row', { has: page.locator(`a[href="${lessonPath}"]`) })
  await expect(plan).toBeVisible()
  await expect(page.locator('.lp-search__clear')).toBeVisible()
  await audit(page, 'Lesson plans and search clear control')
  await plan.getByRole('button', { name: /^\d+ versions/ }).click()
  const versionList = page.getByRole('dialog').locator('.vp-line-open')
  await expect(versionList.first()).toBeVisible()
  expect(await versionList.count()).toBeGreaterThan(1)
  await audit(page, 'Catalogue version list')

  await page.goto(`${BASE}${lessonPath}`)
  await expect(page.getByRole('link', { name: 'Back to lesson plans', exact: true })).toBeVisible()
  await expectHeadingGap(page, '.lesson-release-notice')
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
  await expect(
    page.locator('.export-bar').getByRole('button', { name: 'PDF', exact: true }),
  ).toBeVisible()
  await expect(page.locator('.doc-nav')).toBeVisible()
  await page.locator('#lesson-1 > summary').click()
  await expect(page.locator('#lesson-1')).toHaveAttribute('open', '')
  await audit(page, 'Lesson header, toolbar, jump links and sections')

  const presentation = page.getByRole('button', { name: 'Lesson 1 presentation', exact: true })
  await presentation.click()
  await expect(page.locator('.presentation-menu .share-menu')).toBeVisible()
  await audit(page, 'Presentation menu')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Share/ }).click()
  await expect(page.locator('.export-bar .share-menu')).toBeVisible()
  await audit(page, 'Lesson Share menu')

  await page.goto(`${BASE}${lessonPath}/compare?from=${savedId}`)
  await expectHeadingGap(page, '.compare-controls')
  await audit(page, 'Compare')

  await page.goto(`${BASE}/discuss`)
  await expect(page.getByRole('link', { name: 'Start a discussion' })).toBeVisible()
  await expectHeadingGap(page, ':is(.school-name, .disc-notice)')
  await audit(page, 'Discussions list')
  await page.goto(`${BASE}/discuss/most-discussed`)
  await expectHeadingGap(page, ':is(.school-name, .disc-tabs)')
  await audit(page, 'Most discussed')
  await page.goto(`${BASE}/discuss/most-edited`)
  await expectHeadingGap(page, ':is(.school-name, .disc-tabs)')
  await audit(page, 'Most edited')
  await page.goto(`${BASE}/discuss/${topicId}`)
  await expectHeadingGap(page, '.disc-notice')
  await audit(page, 'Discussion topic')
  await page.getByRole('button', { name: 'More ▾' }).click()
  await expect(page.locator('.disc-moderation .share-menu')).toBeVisible()
  await audit(page, 'Discussion More menu')
  await page.goto(`${BASE}/discuss/new?version=2000000000`)
  await expectHeadingGap(page, '.disc-notice')
  await audit(page, 'New discussion')
  await page.getByRole('button', { name: 'Add lesson reference' }).click()
  await expect(page.getByRole('searchbox', { name: 'Find a lesson by its title' })).toBeVisible()
  await audit(page, 'Discussion reference picker')

  await page.goto(`${BASE}/messages`)
  await expectHeadingGap(page, '.disc-notice')
  const message = page.locator('.msg', { hasText: `${MARK}Hello` })
  await expect(message).toBeVisible()
  await audit(page, 'Messages list')
  await message.getByRole('button', { name: 'Reply' }).click()
  await expect(message.locator('.msg-reply__body')).toBeVisible()
  await audit(page, 'Message reply')
  await page.getByRole('button', { name: 'New message' }).click()
  await expect(page.locator('.msg-compose')).toBeVisible()
  await expectHeadingGap(page, '.disc-notice')
  await audit(page, 'Compose a message')

  // A Site administrator's short page (#856); the teacher's grid has its own test below.
  await page.goto(`${BASE}/what-i-teach`)
  await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
  await audit(page, 'What I teach for a Site administrator')

  await page.goto(`${BASE}/guide`)
  await expectHeadingGap(page, 'p')
  await audit(page, 'Guide')
  await page.locator('.guide-accordion__trigger[aria-expanded="false"]').first().click()
  await audit(page, 'Guide with a section open')

  await page.goto(`${BASE}/ares-upload`)
  await expectHeadingGap(page, 'p')
  await expect(page.getByRole('button', { name: 'Upload and review' })).toBeVisible()
  await audit(page, 'Upload page')

  await page.getByRole('button', { name: /^Account menu/ }).click()
  await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible()
  await audit(page, 'Account menu')
  await page.getByRole('button', { name: 'Change display name' }).click()
  await expect(page.locator('.user-menu__edit-input')).toBeVisible()
  await audit(page, 'Account menu with display name form open')

  await page.setViewportSize({ width: 1280, height: 844 })
  await page.goto(`${BASE}${lessonPath}`)
  await expectHeadingGap(page, '.lesson-release-notice')
  await page.goto(`${BASE}/discuss`)
  await expectHeadingGap(page, ':is(.school-name, .disc-notice)')
})

test('phone spacing on a teacher’s What do you teach?', async ({ page }) => {
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/what-i-teach`)
  await expect(page.getByRole('table', { name: 'What you teach' })).toBeVisible()
  await audit(page, 'What I teach')
  await page.getByRole('button', { name: 'Message the Site Administrator' }).click()
  await expect(page.getByLabel('Message to the Site Administrator')).toBeVisible()
  await audit(page, 'What I teach with a message to the Site Administrator')
})

test('phone spacing in every Manage section and Recently deleted', async ({ page }) => {
  test.setTimeout(120_000)
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/manage`)
  await expect(page.getByRole('heading', { name: 'Manage', exact: true })).toBeVisible()

  const topLevel = page.locator('.lp-manage__section > .lp-accordion > * > .lp-accordion__trigger')
  const nested = page.locator('.lp-accordion__panel .lp-accordion__trigger')
  await expect(topLevel.filter({ hasText: 'Replaced plans and presentations' })).toBeVisible()
  for (const trigger of await topLevel.all()) {
    if ((await trigger.getAttribute('aria-expanded')) === 'false') await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  }
  await expect(nested.first()).toBeVisible()
  await audit(page, 'Manage with top-level sections open')
  for (const trigger of await nested.all()) {
    if ((await trigger.getAttribute('aria-expanded')) === 'false') await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  }
  await expect(
    page.getByRole('checkbox', { name: `Select deleted ${MARK}Version 2.0.2 version 2.0.2` }),
  ).toBeVisible()
  await expect(
    page.getByRole('checkbox', { name: `Select deleted ${MARK}Version 2.0.3 version 2.0.3` }),
  ).toBeVisible()
  await page.getByRole('searchbox', { name: 'Search users by name or email' }).fill(MARK)
  const account = page.locator('.lp-users__summary--person', { hasText: fx.users.siteAdmin.name! })
  await expect(account).toBeVisible()
  await audit(page, 'Manage with all sections open, including Recently deleted')
  await account.click()
  await expect(account).toHaveAttribute('aria-expanded', 'true')
  await audit(page, 'Manage with an account open')
})

for (const width of [390, 1280]) {
  test(`not-found heading spacing at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto(`${BASE}/no-such-spacing-page`)
    await expect(page.getByRole('heading', { name: "We can't find that page." })).toBeVisible()
    await expectHeadingGap(page, 'p')
    if (width === 390) await audit(page, 'Not found')
  })
}
