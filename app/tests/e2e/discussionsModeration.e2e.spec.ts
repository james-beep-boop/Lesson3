/** PR 4b: real browser controls over the already wire-tested moderation and settings endpoints. */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { sql } from '@payloadcms/db-postgres'

import { drizzleOf } from '../helpers/db'
import { expectPairedAtBothWidths } from '../helpers/dialogs'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { clearPostingCaps, createTopicAs, testSubmissionKey } from '../helpers/discussions'
import { MARK, setForumEnabled, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture

const threadModeration = (page: Page) => page.getByRole('group', { name: 'Thread moderation' })
const replyModeration = (page: Page) => page.getByRole('group', { name: 'Reply moderation' })

/** Open the thread's More menu, or a reply's ⋯ menu, with the mouse or the keyboard. */
async function openMenu(menu: Locator, by: 'mouse' | 'keyboard' = 'mouse') {
  const button = menu.getByRole('button', { name: /^More/ })
  // Again until it opens: a page that is still loading ignores the first press, and the refresh after
  // an action replaces the menu with a closed one.
  await expect(async () => {
    if ((await button.getAttribute('aria-expanded')) !== 'true') {
      if (by === 'mouse') await button.click()
      else await button.press('Enter')
    }
    await expect(button).toHaveAttribute('aria-expanded', 'true', { timeout: 1000 })
  }).toPass()
}

async function choose(menu: Locator, item: string) {
  await openMenu(menu)
  await menu.getByRole('button', { name: item, exact: true }).click()
}

/** The same with the keyboard only: Tab from the menu's button to the item, then Enter. */
async function chooseByKeyboard(page: Page, menu: Locator, item: string) {
  await openMenu(menu, 'keyboard')
  const target = menu.getByRole('button', { name: item, exact: true })
  const focused = () => target.evaluate((el) => el === document.activeElement)
  for (let tabs = 0; tabs < 4 && !(await focused()); tabs++) await page.keyboard.press('Tab')
  await expect(target).toBeFocused()
  await page.keyboard.press('Enter')
}

async function expectItem(menu: Locator, item: string) {
  await openMenu(menu)
  await expect(menu.getByRole('button', { name: item, exact: true })).toBeVisible()
}

const replyAsTeacher = (topicId: number, body: string) =>
  fx.payload.create({
    collection: 'discussion-replies',
    data: { topic: topicId, body, joinedAtSeq: 0, submissionKey: testSubmissionKey() } as never,
    overrideAccess: false,
    user: fx.users.teacher,
  })

test.describe('Discussion administration', () => {
  test('a navigation from an already-open thread observes the off switch', async ({ page }) => {
    const topic = await createTopicAs(fx.payload, fx.users.teacher)
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/${topic.id}`)
    await expect(
      page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Discuss/ }),
    ).toBeVisible()
    await setForumEnabled(fx.payload, false)
    await page.getByRole('link', { name: 'Back to discussions' }).click()
    await expect(page.getByRole('link', { name: 'Start a discussion' })).toHaveCount(0)
    await expect(
      page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Discuss/ }),
    ).toHaveAttribute('href', '/discuss/most-edited')
  })
  test('a soft Back from a lesson refreshes the forum switch in the shared navigation', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    await expect(
      page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Discuss/ }),
    ).toBeVisible()
    await setForumEnabled(fx.payload, false)
    await page.getByRole('link', { name: 'Back to lesson plans' }).click()
    await expect(
      page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Discuss/ }),
    ).toHaveAttribute('href', '/discuss/most-edited')
  })
  // ⚑ REAL history traversal (review of #380, GPT 2026-10-11). The tests above click links named "Back";
  // these press the browser's Back, which restores the PAGE from Next's client cache. That is the case a
  // nav summary cannot see, so `NavigationFreshness` must always refresh on it.
  test('browser Back to a lesson after switch-off shows no forum entry points', async ({
    page,
  }) => {
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    await page.getByRole('link', { name: 'Back to lesson plans' }).click()
    await page.waitForURL(`${BASE}/`)
    await setForumEnabled(fx.payload, false)
    await page.goBack()
    await page.waitForURL(new RegExp(`/lessons/${fx.plan.id}$`))
    await expect(
      page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Discuss/ }),
    ).toHaveAttribute('href', '/discuss/most-edited')
    await page.getByRole('button', { name: 'More ▾' }).click()
    await expect(page.getByRole('link', { name: 'Message a colleague' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Start a forum discussion…' })).toHaveCount(0)
  })

  /** What the nav check would answer for this page's user right now. */
  const navState = async (page: Page) =>
    (await page.request.get(`${BASE}/api/discussion-topics/nav-state`)).json()

  // ⚑ GPT review 2026-10-11: isolate the case a nav summary CANNOT see. A redaction changes neither of
  // the two booleans, so only "Back/Forward always refreshes" can show it; a reply by someone else would
  // also flip `unread` and let a refresh-only-on-change check pass by accident.
  test('browser Back to a thread shows a redaction made meanwhile, with the nav state unchanged', async ({
    page,
  }) => {
    const secret = `${MARK}Phone 0700 000 000`
    const topic = await createTopicAs(fx.payload, fx.users.teacher, { body: secret })
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/${topic.id}`)
    await expect(page.getByText(secret)).toBeVisible()
    await page.getByRole('link', { name: 'Back to discussions' }).click()
    await page.waitForURL(`${BASE}/discuss`)

    const before = await navState(page)
    await drizzleOf(fx.payload).execute(
      sql`UPDATE discussion_topics SET body = '', redacted_at = now() WHERE id = ${topic.id}`,
    )
    expect(await navState(page), 'the redaction must not change what the nav check sees').toEqual(
      before,
    )

    await page.goBack()
    await page.waitForURL(new RegExp(`/discuss/${topic.id}`))
    await expect(page.getByText('Removed by the administrator')).toBeVisible()
    await expect(page.getByText(secret)).toHaveCount(0)
  })

  test('browser Back to a thread shows a reply made meanwhile', async ({ page }) => {
    const topic = await createTopicAs(fx.payload, fx.users.teacher)
    await loginAs(page, fx, 'teacher')
    await page.goto(`${BASE}/discuss/${topic.id}`)
    await page.getByRole('link', { name: 'Back to discussions' }).click()
    await page.waitForURL(`${BASE}/discuss`)
    await fx.payload.create({
      collection: 'discussion-replies',
      data: {
        topic: topic.id,
        body: `${MARK}A reply made while you were away`,
        submissionKey: testSubmissionKey(),
        joinedAtSeq: 0,
      } as never,
      overrideAccess: false,
      user: fx.users.editor,
    })
    await page.goBack()
    await page.waitForURL(new RegExp(`/discuss/${topic.id}`))
    await expect(page.getByText(`${MARK}A reply made while you were away`)).toBeVisible()
  })

  test.beforeAll(async () => {
    fx = await setupRoleFixture()
    await setForumEnabled(fx.payload, true)
  })

  test.afterEach(async () => {
    await setForumEnabled(fx.payload, true)
  })
  test.afterAll(async () => {
    if (fx) await clearPostingCaps(fx.payload, Object.values(fx.users))
    await fx?.teardown()
  })

  // The visual matrix (§PR 1 proof): every forum confirmation at desktop and phone width, with the
  // paired-row geometry asserted in each — screenshots for review by eye. Light only: the frontend has
  // no dark theme (`styles.css` defines one palette); the admin dialogs are checked in both
  // (Save settings below in light, Delete lesson plans in manage.e2e in dark).
  test('every moderation dialog keeps its paired buttons at desktop and phone width', async ({
    page,
  }, testInfo) => {
    const topic = await createTopicAs(fx.payload, fx.users.teacher, {
      title: `${MARK}Dialog matrix`,
    })
    await loginAs(page, fx, 'siteAdmin')
    const dialogs = [
      { trigger: 'Pin', title: 'Pin this discussion', action: 'Pin', slug: 'pin' },
      {
        trigger: 'Delete thread',
        title: 'Delete entire thread and all replies',
        action: 'Delete',
        slug: 'delete',
      },
      { trigger: 'Redact', title: 'Redact', action: 'Redact', slug: 'redact' },
    ]
    await page.goto(`${BASE}/discuss/${topic.id}`)
    for (const d of dialogs) {
      await choose(threadModeration(page), d.trigger)
      const dialog = page.getByRole('dialog', { name: d.title, exact: true })
      await expectPairedAtBothWidths(page, dialog, d.action, (w) =>
        testInfo.outputPath(`${d.slug}-${w}.png`),
      )
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(dialog).toHaveCount(0)
    }
  })

  test('pin and unpin require confirmation and update the pinned block', async ({ page }) => {
    const title = `${MARK}Pin controls`
    const topic = await createTopicAs(fx.payload, fx.users.teacher, { title })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/discuss/${topic.id}`)
    await choose(threadModeration(page), 'Pin')
    const pinDialog = page.getByRole('dialog', { name: 'Pin this discussion', exact: true })
    // The title is the whole question (operator decision 2026-10-22): no body paragraph.
    await expect(pinDialog.locator('.modal__body')).toHaveCount(0)
    await pinDialog.getByRole('button', { name: 'Cancel' }).click()
    expect(
      (await fx.payload.findByID({ collection: 'discussion-topics', id: topic.id })).pinnedAt,
    ).toBeFalsy()
    await choose(threadModeration(page), 'Pin')
    await pinDialog.getByRole('button', { name: 'Pin', exact: true }).click()
    await expectItem(threadModeration(page), 'Unpin')
    await page.goto(`${BASE}/discuss`)
    await expect(
      page.getByRole('region', { name: 'Pinned', exact: true }).getByRole('link', { name: title }),
    ).toBeVisible()
    await page.getByRole('link', { name: title }).click()
    await choose(threadModeration(page), 'Unpin')
    await page
      .getByRole('dialog', { name: 'Unpin this discussion', exact: true })
      .getByRole('button', { name: 'Unpin', exact: true })
      .click()
    await expectItem(threadModeration(page), 'Pin')
    await page.goto(`${BASE}/discuss`)
    await expect(
      page.getByRole('region', { name: 'Latest activity' }).getByRole('link', { name: title }),
    ).toBeVisible()
  })

  test('mark as handled, see it on the topic and in the lists, and download the counts', async ({
    page,
  }) => {
    const title = `${MARK}Handled controls`
    const topic = await createTopicAs(fx.payload, fx.users.teacher, {
      title,
      refVersion: fx.version.id,
    })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/discuss/${topic.id}`)
    await choose(threadModeration(page), 'Mark as handled')
    await page
      .getByRole('dialog', { name: 'Mark this discussion as handled', exact: true })
      .getByRole('button', { name: 'Mark', exact: true })
      .click()
    await expect(page.getByText('Handled', { exact: true })).toBeVisible()
    await expectItem(threadModeration(page), 'Mark as open')
    await page.goto(`${BASE}/discuss`)
    await expect(
      page.locator('.disc-row', { hasText: title }).getByText('Handled', { exact: true }),
    ).toBeVisible()

    await page.goto(`${BASE}/discuss/most-discussed?period=all&subject=${fx.subject.id}`)
    await page.getByLabel('Status').selectOption('handled')
    await page.getByRole('button', { name: 'Show', exact: true }).click()
    await page.waitForURL(/status=handled/)
    const downloading = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download this list (.csv)' }).click()
    expect((await downloading).suggestedFilename()).toMatch(
      /^content-manager-most-discussed-.+\.csv$/,
    )
  })

  test('redact title, opening post and reply separately; delete the entire thread', async ({
    page,
  }, testInfo) => {
    const title = `${MARK}Redaction controls`
    const topic = await createTopicAs(fx.payload, fx.users.teacher, {
      title,
      body: 'Opening text to remove',
    })
    const reply = await replyAsTeacher(topic.id, 'Reply text to remove')
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/discuss/${topic.id}`)
    // Order Pin · Delete thread · Redact (operator decision 2026-10-22); Handled sits beside Pin.
    await openMenu(threadModeration(page))
    await expect(threadModeration(page).getByRole('button')).toHaveText([
      'More ▾',
      'Pin',
      'Mark as handled',
      'Delete thread',
      'Redact',
    ])
    await choose(threadModeration(page), 'Redact')
    const dialog = page.getByRole('dialog', { name: 'Redact', exact: true })
    await expect(dialog).toContainText('Existing backups keep the text until they age out.')
    await page.screenshot({ path: testInfo.outputPath('redaction-desktop.png') })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: testInfo.outputPath('redaction-mobile.png') })
    await page.setViewportSize({ width: 1280, height: 720 })
    await expect(dialog.getByRole('button', { name: 'Redact', exact: true })).toBeDisabled()
    await dialog.getByLabel('Title', { exact: true }).check()
    await dialog.getByRole('button', { name: 'Redact', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: 'Title removed by the administrator' }),
    ).toBeVisible()
    await expect(page.getByText('Opening text to remove', { exact: true })).toBeVisible()
    await choose(threadModeration(page), 'Redact')
    await expect(dialog.getByLabel('Title', { exact: true })).toHaveCount(0)
    await dialog.getByLabel('Opening post').check()
    await dialog.getByRole('button', { name: 'Redact', exact: true }).click()
    await expect(page.getByRole('region', { name: 'Opening post', exact: true })).toContainText(
      'Removed by the administrator',
    )
    await openMenu(threadModeration(page))
    await expect(threadModeration(page).getByRole('button', { name: 'Redact' })).toHaveCount(0)
    await expect(
      page.getByRole('button', {
        name: `More actions for the reply by ${fx.users.teacher.name}`,
        exact: true,
      }),
    ).toBeVisible()
    await choose(replyModeration(page), 'Redact')
    await dialog.getByRole('button', { name: 'Redact', exact: true }).click()
    await expect(page.locator('#reply-1')).toContainText('Removed by the administrator')
    await expect(replyModeration(page), 'nothing is left to do on the reply').toHaveCount(0)
    expect(
      (await fx.payload.findByID({ collection: 'discussion-replies', id: reply.id })).body,
    ).toBe('')
    await choose(threadModeration(page), 'Delete thread')
    const deletion = page.getByRole('dialog', {
      name: 'Delete entire thread and all replies',
      exact: true,
    })
    await expect(deletion).toContainText('This cannot be undone.')
    await deletion.getByRole('button', { name: 'Cancel' }).click()
    expect(
      await fx.payload.count({
        collection: 'discussion-topics',
        where: { id: { equals: topic.id } },
      }),
    ).toMatchObject({ totalDocs: 1 })
    await choose(threadModeration(page), 'Delete thread')
    await deletion.getByRole('button', { name: 'Delete', exact: true }).click()
    await page.waitForURL(`${BASE}/discuss`)
    expect(
      await fx.payload.count({
        collection: 'discussion-replies',
        where: { topic: { equals: topic.id } },
      }),
    ).toMatchObject({ totalDocs: 0 })
    expect((await page.goto(`${BASE}/discuss/${topic.id}`))?.status()).toBe(404)
  })

  test('pin, mark as handled, redact and delete with the keyboard only', async ({ page }) => {
    const topic = await createTopicAs(fx.payload, fx.users.teacher, {
      title: `${MARK}Keyboard moderation`,
    })
    await replyAsTeacher(topic.id, 'Reply to redact')
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/discuss/${topic.id}`)
    const thread = threadModeration(page)
    const more = thread.getByRole('button', { name: 'More ▾' })
    const dialog = page.getByRole('dialog')
    /** Tab from Cancel, which the dialog focuses first, to the action. */
    const confirm = async () => {
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      await expect(dialog).toHaveCount(0)
    }

    // Escape closes the menu, or the dialog it opened, and focus comes back to More each time.
    await openMenu(thread, 'keyboard')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Escape')
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await expect(more).toBeFocused()
    await chooseByKeyboard(page, thread, 'Pin')
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(more).toBeFocused()

    await chooseByKeyboard(page, thread, 'Pin')
    await confirm()
    expect(
      (await fx.payload.findByID({ collection: 'discussion-topics', id: topic.id })).pinnedAt,
    ).toBeTruthy()
    await page.reload()
    await chooseByKeyboard(page, thread, 'Mark as handled')
    await confirm()
    await expect(page.getByText('Handled', { exact: true })).toBeVisible()
    await chooseByKeyboard(page, replyModeration(page), 'Redact')
    await confirm()
    await expect(page.locator('#reply-1')).toContainText('Removed by the administrator')
    await chooseByKeyboard(page, thread, 'Delete thread')
    await confirm()
    await page.waitForURL(`${BASE}/discuss`)
    expect(
      await fx.payload.count({
        collection: 'discussion-topics',
        where: { id: { equals: topic.id } },
      }),
    ).toMatchObject({ totalDocs: 0 })
  })

  test('teachers and subject administrators see no moderation or System Features controls', async ({
    page,
  }) => {
    const topic = await createTopicAs(fx.payload, fx.users.teacher)
    await replyAsTeacher(topic.id, 'A reply')
    for (const role of ['teacher', 'subjectAdmin'] as const) {
      await page.context().clearCookies()
      await loginAs(page, fx, role)
      await page.goto(`${BASE}/discuss/${topic.id}`)
      await expect(page.locator('#reply-1')).toBeVisible()
      await expect(page.getByRole('button', { name: /^More/ })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Delete thread' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: /^Redact|^Pin$/ })).toHaveCount(0)
      if (role === 'subjectAdmin') {
        await page.goto(`${BASE}/manage?open=system,system.features`)
        await expect(page.getByLabel('Discussions enabled')).toHaveCount(0)
      }
    }
  })

  test('a pending switch writes only after password Save; while off only administrator moderation remains', async ({
    page,
    browser,
  }, testInfo) => {
    const topic = await createTopicAs(fx.payload, fx.users.teacher, {
      title: `${MARK}Off moderation`,
    })
    const teacher = await browser.newPage()
    try {
      await loginAs(teacher, fx, 'teacher')
      await loginAs(page, fx, 'siteAdmin')
      await page.goto(`${BASE}/manage?open=system,system.features`)
      const toggle = page.getByLabel('Discussions enabled')
      await toggle.uncheck()
      expect(
        (await fx.payload.findGlobal({ slug: 'system-settings' })).features?.forumEnabled,
      ).toBe(true)
      await expect(page.getByText('Unsaved change: switch Discussions off.')).toBeVisible()
      // Scope Save to Features: other Manage panels have their own Save controls.
      await page
        .locator('.lp-system-features')
        .getByRole('button', { name: 'Save changes', exact: true })
        .click()
      const save = page.getByRole('dialog', { name: 'Save settings', exact: true })
      await expectPairedAtBothWidths(page, save, 'Save settings', (w) =>
        testInfo.outputPath(`system-save-${w}.png`),
      )
      await save.getByLabel('Your password').fill('not-the-password')
      await save.getByRole('button', { name: 'Save settings', exact: true }).click()
      await expect(save.getByRole('alert')).toContainText('password')
      expect(
        (await fx.payload.findGlobal({ slug: 'system-settings' })).features?.forumEnabled,
      ).toBe(true)
      await save.getByLabel('Your password').fill(fx.password)
      await save.getByRole('button', { name: 'Save settings', exact: true }).click()
      await expect(save).toHaveCount(0)
      await expect(toggle).not.toBeChecked()
      await expect(
        page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Discuss/ }),
      ).toHaveAttribute('href', '/discuss/most-edited')
      await page.reload()
      await expect(toggle).not.toBeChecked()
      await page.getByRole('link', { name: 'Moderate discussions' }).click()
      await expect(page.getByText('Discussions are switched off.', { exact: false })).toBeVisible()
      await expect(page.getByRole('search')).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'Start a discussion' })).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'Most discussed' })).toHaveCount(0)
      await expect(
        page.getByRole('navigation', { name: 'Discussion views' }).getByRole('link'),
      ).toHaveText(['Most edited'])
      await page.getByRole('link', { name: `${MARK}Off moderation` }).click()
      await openMenu(threadModeration(page))
      await expect(threadModeration(page).getByRole('button')).toHaveText([
        'More ▾',
        'Delete thread',
        'Redact',
      ])
      await expect(page.getByLabel('Reply', { exact: true })).toHaveCount(0)
      await expect(
        page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Discuss/ }),
      ).toHaveAttribute('href', '/discuss/most-edited')
      await choose(threadModeration(page), 'Redact')
      await page.getByRole('dialog').getByLabel('Opening post').check()
      await page.getByRole('dialog').getByRole('button', { name: 'Redact', exact: true }).click()
      await expect(page.getByRole('region', { name: 'Opening post', exact: true })).toContainText(
        'Removed by the administrator',
      )
      await choose(threadModeration(page), 'Delete thread')
      await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
      await page.waitForURL(`${BASE}/discuss`)
      expect(
        await fx.payload.count({
          collection: 'discussion-topics',
          where: { id: { equals: topic.id } },
        }),
      ).toMatchObject({ totalDocs: 0 })
      expect((await page.goto(`${BASE}/discuss/new`))?.status()).toBe(404)
      expect((await page.goto(`${BASE}/discuss/most-discussed`))?.status()).toBe(404)
      expect((await teacher.goto(`${BASE}/discuss`))?.status()).toBe(404)
      expect((await teacher.goto(`${BASE}/discuss/new`))?.status()).toBe(404)
      expect((await teacher.goto(`${BASE}/discuss/most-discussed`))?.status()).toBe(404)
      // It counts edits, not posts, so it stays (issue 1295).
      expect((await teacher.goto(`${BASE}/discuss/most-edited`))?.status()).toBe(200)
      await expect(
        teacher.getByRole('navigation', { name: 'Discussion views' }).getByRole('link'),
      ).toHaveText(['Most edited'])
      await page.goto(`${BASE}/manage?open=system,system.features`)
      await toggle.check()
      await page
        .locator('.lp-system-features')
        .getByRole('button', { name: 'Save changes', exact: true })
        .click()
      await save.getByLabel('Your password').fill(fx.password)
      await save.getByRole('button', { name: 'Save settings', exact: true }).click()
      await expect(save).toHaveCount(0)
      await teacher.goto(`${BASE}/discuss`)
      await expect(teacher.getByRole('link', { name: 'Start a discussion' })).toBeVisible()
    } finally {
      await teacher.close()
    }
  })

  test('a stale System page requires reload and never overwrites another administrator’s Save', async ({
    page,
  }) => {
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/manage?open=system,system.features`)
    await page.getByLabel('Discussions enabled').uncheck()
    await setForumEnabled(fx.payload, false)
    await page
      .locator('.lp-system-features')
      .getByRole('button', { name: 'Save changes', exact: true })
      .click()
    await page.getByRole('dialog').getByLabel('Your password').fill(fx.password)
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Save settings', exact: true })
      .click()
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText('changed')
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Reload settings' }),
    ).toBeVisible()
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Save settings', exact: true }),
    ).toHaveCount(0)
  })
})
