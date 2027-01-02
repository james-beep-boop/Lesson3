/**
 * Discussions 4a in a real browser (`docs/archive/DESIGN-discussions-2026-10-09.md` §16.5, 4a contract): the
 * Discussions page, the composers, the reference picker, the nav dot and both entry points, and the
 * off switch.
 *
 * ⚑ THE LOAD-BEARING CASES:
 *   - the dot lights for another's reply and clears once the thread page has been READ (the mark-read
 *     POST after render), never during the GET;
 *   - a reply that LANDED although its answer was lost — on page 2 of a long thread — is recovered by
 *     key and shown on its own page, not posted twice (GPT review 2026-10-10);
 *   - while the forum is off there is no page, no nav item and no entry point.
 *
 * Runs exactly like `catalogue.e2e.spec.ts` — see `manage.e2e.spec.ts`'s header.
 */
import { test, expect, type Page } from '@playwright/test'
import { sql } from '@payloadcms/db-postgres'

import { expectSharingNotice } from '../helpers/sharingNotice'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { drizzleOf, rowsOf } from '../helpers/db'
import { clearPostingCaps, createTopicAs, testSubmissionKey } from '../helpers/discussions'
import {
  createVersionFixture,
  MARK,
  minimalBundleContent,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import type { LessonBundleVersion } from '../../src/payload-types'

let fx: RoleFixture
/** A saved version authored by the Teacher with editing access, based on the Official one. */
let saved: LessonBundleVersion

const primaryNav = (page: Page) => page.getByRole('navigation', { name: 'Primary' })

/** Posts from `/discuss/new`; resolves once the thread shows and the just-posted flag has left the URL. */
async function startDiscussion(page: Page, title: string, body: string) {
  await page.getByLabel('Title').fill(title)
  await page.getByLabel('Post', { exact: true }).fill(body)
  await page.getByRole('button', { name: 'Post', exact: true }).click()
  await page.waitForURL(/\/discuss\/\d+$/)
}

/** What the foot of a thread shows straight after you post (issue 755). */
const postedPanel = (page: Page) => page.getByRole('region', { name: 'Posted' })
const replyBox = (page: Page) => page.getByLabel('Reply', { exact: true })

async function expectJustPosted(page: Page) {
  await expect(postedPanel(page).getByRole('status')).toHaveText('Your post is up.')
  await expect(postedPanel(page).getByRole('link', { name: 'Back to discussions' })).toBeVisible()
  await expect(postedPanel(page).getByRole('button', { name: 'Add a reply' })).toBeVisible()
  await expect(replyBox(page)).toHaveCount(0)
}

test.describe('Discussions', () => {
  test.beforeAll(async () => {
    fx = await setupRoleFixture()
    await setForumEnabled(fx.payload, true)
    saved = (await fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.1',
        title: `${MARK}Plan v1.0.1`,
        sourceVersion: fx.version.id,
        author: fx.users.editor.id,
        ...minimalBundleContent(),
      } as never,
      overrideAccess: true,
    })) as LessonBundleVersion
  })

  test.afterAll(async () => {
    if (fx) {
      await setForumEnabled(fx.payload, true)
      await clearPostingCaps(fx.payload, Object.values(fx.users))
    }
    await fx?.teardown()
  })

  test('Share → Start a forum discussion… opens a discussion that references the version', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${saved.id}`)
    await page.getByRole('button', { name: /^Share/ }).click()
    await page.getByRole('link', { name: 'Start a forum discussion…' }).click()
    await page.waitForURL(new RegExp(`/discuss/new\\?version=${saved.id}$`))
    await expect(page.getByText('Lesson reference:')).toBeVisible()

    await startDiscussion(page, `${MARK}About v1.0.1`, 'What changed in the starter?')
    await expect(page.getByRole('heading', { name: `${MARK}About v1.0.1` })).toBeVisible()
    await expect(page.getByText('What changed in the starter?')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Compare changes' })).toHaveAttribute(
      'href',
      `/lessons/${fx.plan.id}/compare?from=${fx.version.id}&to=${saved.id}`,
    )
    const frame = page.locator('.disc-frame')
    await expect(frame).toContainText(`${MARK}Biology · Grade 12 · ${MARK}Sub-strand`)
    await expect(frame).toContainText('Lesson plan · Version 1.0.1')
    await expect(frame.getByRole('link')).toHaveCount(2)
    for (const link of await frame.getByRole('link').all()) {
      const rect = await link.boundingBox()
      expect(rect?.height).toBeGreaterThanOrEqual(44)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
    const topicUrl = page.url()
    await page.context().clearCookies()
    await loginAs(page, fx, 'teacher')
    await page.goto(topicUrl)
    await expectSharingNotice(page)
    await expect(page.getByText('What changed in the starter?')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Compare changes' })).toHaveCount(0)
    const [landing] = await Promise.all([
      page.context().waitForEvent('page'),
      frame.getByRole('link', { name: 'Open lesson plan' }).click(),
    ])
    await expect(landing.locator('.doc-disclosure').first()).toBeVisible()
    await expect(landing.getByRole('note')).toHaveText(
      'The link you followed was to a working copy of this lesson plan. This is the current version, the one to teach from.',
    )
    await landing.close()
  })

  test('the picker prevents posting while versions load and until a version is chosen', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}/discuss/new`)
    await page.getByLabel('Title').fill(`${MARK}Picked`)
    await page.getByLabel('Post', { exact: true }).fill('Picked by hand.')
    const post = page.getByRole('button', { name: 'Post', exact: true })
    let releaseVersions!: () => void
    const versionsReady = new Promise<void>((resolve) => {
      releaseVersions = resolve
    })
    await page.route('**/api/lesson-bundle-versions?**', async (route) => {
      const response = await route.fetch()
      await versionsReady
      await route.fulfill({ response })
    })
    try {
      await page.getByRole('button', { name: 'Add lesson reference' }).click()
      const search = page.getByLabel('Find a lesson by its title')
      await search.fill(`${MARK}Plan`)
      await search.press('Enter')
      await expect(page).toHaveURL(`${BASE}/discuss/new`)
      const { totalDocs } = await fx.payload.count({
        collection: 'discussion-topics',
        where: { title: { equals: `${MARK}Picked` } },
        overrideAccess: true,
      })
      expect(totalDocs, 'Enter in lesson search must not create a discussion').toBe(0)
      await page.getByRole('button', { name: new RegExp(`${MARK}Plan`, 'i') }).click()
      await expect(page.getByText('Loading versions…')).toBeVisible()
      await expect(post).toBeDisabled()
      await expect(
        page.getByRole('group', { name: 'Add lesson reference' }).getByRole('status'),
      ).toBeVisible()
      await expect(
        page.getByRole('group', { name: 'Add lesson reference' }).getByRole('status'),
      ).toContainText('Choose a lesson version before posting, or cancel')
    } finally {
      releaseVersions()
    }
    await expect(
      page.getByRole('button', { name: 'Add reference: v1.0.1', exact: true }),
    ).toBeVisible()
    await expect(post).toBeDisabled()
    const addReference = page.getByRole('button', { name: 'Add reference: v1.0.1', exact: true })
    await expect(addReference).toHaveClass('btn')
    await expect(addReference).toHaveAccessibleDescription(/\d+ \w+ \d{4}/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
    await test.info().attach('reference-picker-mobile', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    })
    await addReference.click()
    await expect(page.getByText('Lesson reference:')).toBeVisible()
    await expect(post).toBeEnabled()
    await post.click()
    await page.waitForURL(/\/discuss\/\d+$/)
    await expect(page.getByRole('link', { name: 'Compare changes' })).toBeVisible()
  })

  test('a reply waits for its selected lesson version and preserves the link', async ({ page }) => {
    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}/discuss/new`)
    await startDiscussion(page, `${MARK}Reply reference`, 'Please compare this version.')
    const topicId = Number(page.url().split('/').pop())
    const threadUrl = page.url()
    await page.getByRole('button', { name: 'Add a reply' }).click()
    await page.getByLabel('Reply', { exact: true }).fill('Here is the version to compare.')
    const post = page.getByRole('button', { name: 'Post reply' })
    let releaseVersions!: () => void
    const versionsReady = new Promise<void>((resolve) => {
      releaseVersions = resolve
    })
    await page.route('**/api/lesson-bundle-versions?**', async (route) => {
      const response = await route.fetch()
      await versionsReady
      await route.fulfill({ response })
    })
    try {
      await page.getByRole('button', { name: 'Add lesson reference' }).click()
      const search = page.getByLabel('Find a lesson by its title')
      await search.fill(`${MARK}Plan`)
      await search.press('Enter')
      await expect(page).toHaveURL(threadUrl)
      const { totalDocs } = await fx.payload.count({
        collection: 'discussion-replies',
        where: { topic: { equals: topicId } },
        overrideAccess: true,
      })
      expect(totalDocs, 'Enter in lesson search must not create a reply').toBe(0)
      await page.getByRole('button', { name: new RegExp(`${MARK}Plan`, 'i') }).click()
      await expect(page.getByText('Loading versions…')).toBeVisible()
      await expect(post).toBeDisabled()
    } finally {
      releaseVersions()
    }
    await expect(
      page.getByRole('button', { name: 'Add reference: v1.0.1', exact: true }),
    ).toBeVisible()
    await expect(post).toBeDisabled()
    await page.getByRole('button', { name: 'Add reference: v1.0.1', exact: true }).click()
    await expect(post).toBeEnabled()
    await post.click()
    await page.waitForURL(/#reply-1$/)
    await expect(
      page.locator('#reply-1').getByRole('link', { name: 'Compare changes' }),
    ).toHaveAttribute('href', `/lessons/${fx.plan.id}/compare?from=${fx.version.id}&to=${saved.id}`)
  })

  // ⚑ Issue 755: landing on your own post with an open reply box read as "now reply to yourself".
  test('after starting a discussion: confirmation and Back to discussions, no open reply box', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/new`)
    await startDiscussion(page, `${MARK}Just posted`, 'First post.')
    await expectJustPosted(page)

    // Add a reply opens the box, focused, and a reply from it lands with the confirmation again.
    await postedPanel(page).getByRole('button', { name: 'Add a reply' }).click()
    await expect(replyBox(page)).toBeFocused()
    await expect(postedPanel(page)).toHaveCount(0)
    await replyBox(page).fill('One more thing.')
    await page.getByRole('button', { name: 'Post reply' }).click()
    await page.waitForURL(/\?page=1#reply-1$/)
    await expect(page.locator('#reply-1')).toContainText('One more thing.')
    await expectJustPosted(page)

    await postedPanel(page).getByRole('link', { name: 'Back to discussions' }).click()
    await page.waitForURL(`${BASE}/discuss`)
  })

  test('after posting a reply: confirmation, Add a reply opens the box, and a reload shows it', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/new`)
    await startDiscussion(page, `${MARK}Reply then back`, 'Opening post.')
    const threadUrl = page.url()

    // Opened from a link: the reply box, as before.
    await page.goto(threadUrl)
    await expect(postedPanel(page)).toHaveCount(0)
    await replyBox(page).fill('A reply.')
    await page.getByRole('button', { name: 'Post reply' }).click()
    await page.waitForURL(/\?page=1#reply-1$/)
    await expect(page.locator('#reply-1')).toContainText('A reply.')
    await expectJustPosted(page)

    await postedPanel(page).getByRole('button', { name: 'Add a reply' }).click()
    await expect(replyBox(page)).toBeVisible()

    // The flag left the address bar, so a reload is an ordinary visit.
    await page.reload()
    await expect(replyBox(page)).toBeVisible()
    await expect(postedPanel(page)).toHaveCount(0)
    await replyBox(page).fill('Another reply.')
    await page.getByRole('button', { name: 'Post reply' }).click()
    await page.waitForURL(/\?page=1#reply-2$/)
    await expectJustPosted(page)
    await postedPanel(page).getByRole('link', { name: 'Back to discussions' }).click()
    await page.waitForURL(`${BASE}/discuss`)
  })

  test('a reply lights the author’s dot, and reading the thread clears it', async ({ browser }) => {
    const teacher = await browser.newPage()
    await loginAs(teacher, fx, 'teacher')
    await teacher.goto(`${BASE}/discuss/new`)
    await startDiscussion(teacher, `${MARK}Dot`, 'Anyone tried this?')
    const threadUrl = teacher.url()

    await expectJustPosted(teacher)

    // Another user opening the topic (by the address the author's browser now shows) gets the reply box.
    const editor = await browser.newPage()
    await loginAs(editor, fx, 'editor')
    await editor.goto(threadUrl)
    await expect(postedPanel(editor)).toHaveCount(0)
    await expect(editor.locator('.disc-post__meta time')).toHaveText(
      /^\d+ \w+ \d{4}, \d\d:\d\d \(Kenya time\)$/,
    )
    await editor.getByLabel('Reply', { exact: true }).fill('Yes — it works well.')
    await editor.getByRole('button', { name: 'Post reply' }).click()
    // ⚑ Wait for the SERVER-RENDERED reply on its own page, not the text: the typed text is on screen
    // before the post commits, and a teacher who looks then sees "0 replies" (a flake, 2026-10-11).
    await editor.waitForURL(/#reply-1$/)
    await expect(editor.locator('#reply-1')).toContainText('Yes — it works well.')
    await expect(editor.locator('#reply-1 time')).toHaveText(
      /^\d+ \w+ \d{4}, \d\d:\d\d \(Kenya time\)$/,
    )

    await teacher.goto(`${BASE}/discuss`)
    await expectSharingNotice(teacher)
    await expect(
      primaryNav(teacher).getByRole('link', { name: 'Discuss (unread discussions)' }),
    ).toBeVisible()
    await expect(teacher.locator('.disc-row--unread', { hasText: `${MARK}Dot` })).toBeVisible()
    await expect(
      teacher.locator('.disc-row--unread', { hasText: `${MARK}Dot` }).locator('.disc-dot'),
    ).toBeVisible()
    await expect(teacher.getByRole('link', { name: `${MARK}Dot` })).toHaveCSS('font-weight', '600')

    const marked = teacher.waitForResponse((r) => r.url().includes('/mark-read') && r.ok())
    await teacher.getByRole('link', { name: `${MARK}Dot` }).click()
    await marked
    await expect(
      primaryNav(teacher).getByRole('link', { name: 'Discuss', exact: true }),
    ).toBeVisible()
    await teacher.goto(`${BASE}/discuss`)
    await expect(
      primaryNav(teacher).getByRole('link', { name: 'Discuss', exact: true }),
    ).toBeVisible()
    await expect(teacher.locator('.disc-row--unread', { hasText: `${MARK}Dot` })).toHaveCount(0)
    await Promise.all([teacher.close(), editor.close()])
  })

  test('the number of notes waiting fits beside the dot and Manage at 390px, and follows a post and a delete', async ({
    page,
  }) => {
    const { payload } = fx
    const owner = fx.users.editor
    for (const text of ['First note', 'Second note', 'Third note']) {
      await payload.create({
        collection: 'feedback-notes',
        data: {
          owner: owner.id,
          clientNoteId: testSubmissionKey(),
          refVersion: fx.version.id,
          originalSlide: 8,
          originalVersionLabel: '1.0.4',
          text,
          writtenAt: new Date().toISOString(),
          source: 'classroom-manager',
        },
      })
    }
    const topic = await createTopicAs(payload, owner, { title: `${MARK}Notes and dot` })
    await payload.create({
      collection: 'discussion-replies',
      data: {
        topic: topic.id,
        body: 'A reply.',
        joinedAtSeq: 0,
        submissionKey: testSubmissionKey(),
      } as never,
      user: fx.users.teacher,
      overrideAccess: false,
    })

    await page.setViewportSize({ width: 390, height: 844 })
    await loginAs(page, fx, 'editor')
    const nav = primaryNav(page)
    const discuss = (notes: string) =>
      nav.getByRole('link', { name: `Discuss (unread discussions) (${notes} to review)` })
    for (const path of ['/', `/admin/collections/lesson-bundle-versions/${saved.id}`, '/discuss']) {
      await page.goto(`${BASE}${path}`)
      await expect(discuss('3 notes')).toBeVisible()
      await expect(nav.getByRole('link', { name: 'Manage' })).toBeVisible()
      // Every item is inside the screen, and the links share one line. The avatar may wrap below them.
      const boxes = await nav.locator('.app-nav__link, .user-menu__avatar').evaluateAll((items) =>
        items.map((item) => {
          const { left, right, top, bottom } = item.getBoundingClientRect()
          return { left, right, middle: (top + bottom) / 2 }
        }),
      )
      expect(boxes, path).toHaveLength(5)
      for (const { left, right } of boxes) {
        expect(left, path).toBeGreaterThanOrEqual(0)
        expect(right, path).toBeLessThanOrEqual(390)
      }
      for (const { middle } of boxes.slice(0, 4)) {
        expect(Math.abs(middle - boxes[0]!.middle), path).toBeLessThan(10)
      }
    }

    const notes = page.locator('#notes-for-later')
    await expect(notes.locator('.disc-notice')).toContainText('You have 3 notes to review.')
    const row = (text: string) => notes.locator('.disc-note', { hasText: text })
    await row('First note').getByRole('button', { name: 'Delete' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
    await expect(discuss('2 notes')).toBeVisible()
    await row('Second note').getByRole('link', { name: 'Post to forum' }).click()
    await page.waitForURL(/\/discuss\/new\?note=\d+$/)
    // The form fits at 390px with the slide the note was written for (issue 1478).
    await expect(page.getByText('This is your note. Say what happened in class')).toBeVisible()
    await expect(page.getByText('Written for slide 8 of version 1.0.4')).toBeVisible()
    await expect(page.getByRole('button', { name: /^Remove: Written for slide 8/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await startDiscussion(page, `${MARK}From a note`, 'Second note, finished')
    await expect(page.locator('.disc-frame__detail')).toContainText(
      'Written for slide 8 of version 1.0.4',
    )
    await expect(discuss('1 note')).toBeVisible()
  })

  test('a reply whose answer was lost is found by its key — on page 2 — and not posted twice', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/new`)
    await startDiscussion(page, `${MARK}Long thread`, 'Fifty replies follow.')
    const topicId = Number(page.url().split('/').pop())
    const db = drizzleOf(fx.payload)
    await db.execute(sql`
      INSERT INTO discussion_replies
        (topic_id, seq, body, author_id, submission_key, uid, origin_installation)
      SELECT ${topicId}, g, 'Earlier reply ' || g, ${fx.users.editor.id}, ${`e2e-${topicId}-`} || g,
        gen_random_uuid()::text,
        (SELECT installation_id FROM system_settings ORDER BY id LIMIT 1)
        FROM generate_series(1, 50) g`)
    await db.execute(sql`UPDATE discussion_topics SET last_seq = 50 WHERE id = ${topicId}`)

    await page.goto(`${BASE}/discuss/${topicId}?page=1`)
    // Let the create reach the server, then drop its answer: the reply lands, the browser never hears.
    await page.route('**/api/discussion-replies', async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await route.fetch()
      await route.abort('failed')
    })
    await page.getByLabel('Reply', { exact: true }).fill('Reply fifty-one.')
    await page.getByRole('button', { name: 'Post reply' }).click()

    await page.waitForURL(new RegExp(`/discuss/${topicId}\\?page=2#reply-51$`))
    await expect(page.locator('#reply-51')).toContainText('Reply fifty-one.')
    await expectJustPosted(page)
    // ⚑ Review of #755: the pager is an ordinary visit, so page 1 shows the reply box, not the
    // confirmation the reply-51 page showed.
    await page
      .getByRole('navigation', { name: 'Reply pages' })
      .first()
      .getByRole('link', { name: 'Previous' })
      .click()
    await page.waitForURL(new RegExp(`/discuss/${topicId}\\?page=1$`))
    await expect(replyBox(page)).toBeVisible()
    await expect(postedPanel(page)).toHaveCount(0)
    const [{ count }] = rowsOf<{ count: number }>(
      await db.execute(
        sql`SELECT count(*)::int AS count FROM discussion_replies WHERE topic_id = ${topicId} AND body = 'Reply fifty-one.'`,
      ),
    )
    expect(count).toBe(1)
  })

  // ⚑ GPT review 2026-10-11, end to end: the first answer AND the lookup are lost, so the outcome is
  // unknown; a retry refused because the forum was switched off must NOT unlock the form (it says nothing
  // about the first attempt); the next retry meets the server's 409 and is resolved by key.
  test('an unknown outcome stays locked through a refused retry, then resolves through 409', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/new`)
    let firstPost = true
    let lookupDown = true
    await page.route('**/api/discussion-topics**', async (route) => {
      const request = route.request()
      if (request.method() === 'POST') {
        if (!firstPost) return route.continue()
        firstPost = false
        await route.fetch() // it lands…
        return route.abort('failed') // …and the answer is lost
      }
      return lookupDown ? route.abort('failed') : route.continue()
    })
    const title = `${MARK}Unknown outcome`
    await page.getByLabel('Title').fill(title)
    await page.getByLabel('Post', { exact: true }).fill('Did this post?')
    await page.getByRole('button', { name: 'Post', exact: true }).click()

    await expect(page.getByText('We could not tell whether that was posted')).toBeVisible()
    await expect(page.getByLabel('Title')).toHaveAttribute('readonly', '')

    await setForumEnabled(fx.payload, false)
    try {
      await page.getByRole('button', { name: 'Try again' }).click()
      await expect(page.getByText('copy it before you reload')).toBeVisible()
      await expect(page.getByLabel('Title'), 'a refused retry settles nothing').toHaveAttribute(
        'readonly',
        '',
      )
      await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
    } finally {
      await setForumEnabled(fx.payload, true)
    }

    lookupDown = false
    await page.getByRole('button', { name: 'Try again' }).click()
    await page.waitForURL(/\/discuss\/\d+$/)
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    const { totalDocs } = await fx.payload.count({
      collection: 'discussion-topics',
      where: { title: { equals: title } },
      overrideAccess: true,
    })
    expect(totalDocs).toBe(1)
  })

  test('a row says who, about what, how many replies and when, and links only to the discussion', async ({
    page,
  }) => {
    const title = `${MARK}Quiet row`
    const topic = await createTopicAs(fx.payload, fx.users.editor, {
      title,
      refVersion: fx.version.id,
      tags: ['mistake'],
    })
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss`)
    const row = page.locator('.disc-row', { hasText: title })
    await expect(row.getByRole('link')).toHaveCount(1)
    await expect(row.getByRole('link', { name: title })).toHaveAttribute(
      'href',
      `/discuss/${topic.id}`,
    )
    await expect(row.locator('.disc-row__meta')).toHaveText(
      `${fx.users.editor.name} · ${MARK}Biology · Grade 12 · ${MARK}Sub-strand`,
    )
    await expect(row.getByText('Mistake', { exact: true })).toBeVisible()
    await expect(row.locator('.disc-row__activity')).toContainText('0 replies · Today')
    await expect(row.locator('time')).toHaveAttribute(
      'title',
      /^\d+ \w+ \d{4}, \d\d:\d\d \(Kenya time\)$/,
    )
  })

  test('a Most discussed row that only a reply names opens the thread at that reply, marked', async ({
    page,
  }) => {
    const plan = await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Reply only plan`, subjectGrade: fx.subjectGrade.id },
    })
    const version = await createVersionFixture(fx.payload, {
      planId: plan.id,
      subjectGradeId: fx.subjectGrade.id,
      semver: '1.0.0',
    })
    const topic = await createTopicAs(fx.payload, fx.users.editor)
    await fx.payload.create({
      collection: 'discussion-replies',
      data: {
        topic: topic.id,
        body: 'See this plan.',
        submissionKey: testSubmissionKey(),
        joinedAtSeq: 0,
        refVersion: version.id,
      } as never,
      overrideAccess: false,
      user: fx.users.editor,
    })
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/most-discussed?period=all&subject=${fx.subject.id}`)
    await page.getByRole('link', { name: /Reply only plan/ }).click()
    await page.waitForURL(new RegExp(`/discuss/${topic.id}\\?page=1#reply-1$`))
    await expect(page.locator('#reply-1')).toContainText('See this plan.')
    await expect(page.locator('#reply-1')).toHaveCSS('outline-style', 'solid')
    await expect(page.locator('#post-0')).toHaveCSS('outline-style', 'none')
  })

  test('a post whose version was deleted says so and has no button', async ({ page }) => {
    const version = await createVersionFixture(fx.payload, {
      planId: fx.plan.id,
      subjectGradeId: fx.subjectGrade.id,
      semver: '1.0.9',
      authorId: fx.users.editor.id,
    })
    const topic = await createTopicAs(fx.payload, fx.users.editor, { refVersion: version.id })
    await fx.payload.delete({
      collection: 'lesson-bundle-versions',
      id: version.id,
      overrideAccess: true,
    })
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/${topic.id}`)
    const frame = page.locator('.disc-frame')
    await expect(frame).toContainText(`${MARK}Sub-strand`)
    await expect(frame).toContainText('this version is no longer available')
    await expect(frame.getByRole('link')).toHaveCount(0)
  })

  test('at 360px a long title and one very long word wrap on both pages', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await loginAs(page, fx, 'editor')
    const word = 'Pneumonoultramicroscopic'.repeat(9)
    for (const text of ['A long title about moments and forces '.repeat(6), word]) {
      const title = `${MARK}${text}`.slice(0, 200).trim()
      const topic = await createTopicAs(fx.payload, fx.users.editor, {
        body: word,
        refVersion: saved.id,
      })
      // Longer than the form allows, so it is written directly.
      await drizzleOf(fx.payload).execute(
        sql`UPDATE discussion_topics SET title = ${title} WHERE id = ${topic.id}`,
      )
      for (const path of ['/discuss', `/discuss/${topic.id}`]) {
        await page.goto(`${BASE}${path}`)
        await expect(page.getByText(title).first()).toBeVisible()
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
          path,
        ).toBeLessThanOrEqual(360)
      }
    }
  })

  test('Post about these changes is on the author’s saved version', async ({ page }) => {
    await loginAs(page, fx, 'editor')
    await page.goto(`${BASE}/admin/collections/lesson-bundle-versions/${saved.id}`)
    await expect(page.getByRole('link', { name: 'Post about these changes' })).toHaveAttribute(
      'href',
      `/discuss/new?version=${saved.id}`,
    )
  })

  test('an unavailable prefilled version is explained, not dropped silently', async ({ page }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/new?version=999999999`)
    await expect(
      page.getByText('The lesson version you came from is no longer available'),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add lesson reference' })).toBeVisible()
  })

  test('title search', async ({ page }) => {
    await loginAs(page, fx, 'teacher')
    // Its OWN topic: searching for one an earlier test created made this fail when run alone, or
    // after a worker restart (audit F-C72-001).
    await page.goto(`${BASE}/discuss/new`)
    await startDiscussion(page, `${MARK}Searchable`, 'Find me by title.')
    await page.goto(`${BASE}/discuss?q=${encodeURIComponent(`${MARK}Searchable`)}`)
    await expect(page.getByRole('link', { name: `${MARK}Searchable` })).toBeVisible()
    await page.goto(`${BASE}/discuss?q=nothing-matches-this-${Date.now()}`)
    await expect(page.getByText(/No discussion titles match/)).toBeVisible()
  })

  test('while the forum is off there is no page or entry point, and Discuss opens Most edited', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await setForumEnabled(fx.payload, false)
    try {
      const res = await page.goto(`${BASE}/discuss`)
      expect(res?.status()).toBe(404)
      expect((await page.goto(`${BASE}/discuss/new`))?.status()).toBe(404)
      await page.goto(`${BASE}/lessons/${fx.plan.id}?version=${saved.id}`)
      await expect(primaryNav(page).getByRole('link', { name: /^Discuss/ })).toHaveAttribute(
        'href',
        '/discuss/most-edited',
      )
      // A plain Teacher's Share menu is called More (issue 922).
      await page.getByRole('button', { name: 'More ▾' }).click()
      await expect(page.getByRole('link', { name: 'Message a colleague' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Start a forum discussion…' })).toHaveCount(0)
    } finally {
      await setForumEnabled(fx.payload, true)
    }
  })
})
