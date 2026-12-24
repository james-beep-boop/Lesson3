/**
 * The Guide arranged by task (issue 742): at desktop and phone widths, with every section and task
 * open, nothing scrolls the page sideways; the task cards and role labels render; and the lesson kit
 * table drops its "Where to find it" column on a phone. The screenshots of the open Teach a lesson and
 * Adapt a lesson sections are attached for the pull request.
 */
import { expect, test, type Page } from '@playwright/test'
import { E2E_BASE as BASE, loginAs } from '../helpers/e2e'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
test.beforeAll(async () => {
  fx = await setupRoleFixture()
})
test.afterAll(async () => {
  await fx?.teardown()
})

/** Opens every closed section, then every closed task inside them, until nothing is left closed. */
async function openEverything(page: Page) {
  const closed = page.locator('.guide-accordion__trigger[aria-expanded="false"]')
  for (let guard = 0; (await closed.count()) > 0; guard++) {
    expect(guard, 'a trigger did not open').toBeLessThan(100)
    await closed.first().click()
  }
}

async function attachSection(page: Page, id: string, name: string) {
  const section = page.locator(`#${id}`)
  await section.scrollIntoViewIfNeeded()
  await test.info().attach(name, {
    body: await section.screenshot(),
    contentType: 'image/png',
  })
}

for (const width of [1280, 390, 320]) {
  test(`Guide at ${width}px: all sections open, no sideways scroll`, async ({ page }) => {
    const phone = width < 640
    await page.setViewportSize({ width, height: 900 })
    await loginAs(page, fx, 'siteAdmin')
    await page.goto(`${BASE}/guide`)

    const heading = page.locator('.page-heading')
    const actions = heading.locator('.page-heading__actions')
    const tourButton = actions.getByRole('button', { name: 'Take the Guided Tour Again' })
    const back = actions.getByRole('link', { name: 'Back to lesson plans' })
    await expect(tourButton).toHaveClass('btn')
    await expect(back).toBeVisible()
    await expect(page.getByText('User guide', { exact: true })).toHaveCount(0)
    await expect(page.getByText('Take the tour again', { exact: true })).toHaveCount(0)
    await page.evaluate(() => document.fonts.ready)
    const [tourBox, backBox, headingBox] = await Promise.all([
      tourButton.boundingBox(),
      back.boundingBox(),
      heading.boundingBox(),
    ])
    expect(tourBox!.height).toBe(backBox!.height)
    expect(tourBox!.y).toBeCloseTo(backBox!.y, 0)
    expect(tourBox!.x + tourBox!.width).toBeLessThan(backBox!.x)
    expect(tourBox!.x).toBeGreaterThanOrEqual(headingBox!.x)
    expect(backBox!.x + backBox!.width).toBeCloseTo(headingBox!.x + headingBox!.width, 0)
    if (phone) expect(tourBox!.height).toBeGreaterThanOrEqual(44)

    // Task cards: one per section a Site administrator can use, plus Who can do what and Working
    // together. Manage leads; Working together closes.
    const cards = page.getByRole('navigation', { name: 'Tasks' }).getByRole('link')
    await expect(cards).toHaveCount(7)
    await expect(cards.first().locator('strong')).toHaveText('Manage')
    await expect(cards.last().locator('strong')).toHaveText('Working together')
    const columns = await page
      .locator('.guide-tasks')
      .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(' ').length)
    expect(columns).toBe(phone ? 2 : 3)

    // Who can do what is open on arrival, with its four labels.
    await expect(page.locator('#who .guide-role .guide-chip')).toHaveText([
      'Everyone',
      'Editing access',
      'Subject-grade admin',
      'Site admin',
    ])

    await openEverything(page)

    // Every task has its labels; section headings show theirs on wide screens only.
    const tasks = page.locator('.guide-accordion__item--nested')
    const labelled = page.locator('.guide-accordion__item--nested .guide-who')
    await expect(labelled).toHaveCount(await tasks.count())
    const inline = page.locator('.guide-chips-inline').first()
    if (phone) await expect(inline).toBeHidden()
    else await expect(inline).toBeVisible()

    // The kit table keeps File and Who on a phone and drops Where to find it.
    const kit = page.locator('#teach\\.kit .guide-table')
    await expect(kit.locator('th')).toHaveCount(3)
    const visibleHeads = await kit
      .locator('th')
      .evaluateAll((cells) => cells.filter((cell) => cell.getClientRects().length > 0).length)
    expect(visibleHeads).toBe(phone ? 2 : 3)

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      'horizontal page scroll',
    ).toBeLessThanOrEqual(0)

    await attachSection(page, 'teach', `teach-${width}px`)
    await attachSection(page, 'adapt', `adapt-${width}px`)
  })
}

test('an old deep link lands on the new panel', async ({ page }) => {
  await loginAs(page, fx, 'siteAdmin')
  await page.goto(`${BASE}/guide?open=site-admins&at=site-admins.backups`)
  const trigger = page.getByRole('button', { name: 'Backups and recovery' })
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(trigger).toBeFocused()
})

test('a plain Teacher has three tasks and can reach What I teach from the Guide', async ({
  page,
}) => {
  await loginAs(page, fx, 'teacher')
  await page.goto(`${BASE}/guide`)
  const cards = page.getByRole('navigation', { name: 'Tasks' }).locator('strong')
  await expect(cards).toHaveText(['Find and read', 'Teach a lesson', 'Talk to colleagues'])
  await openEverything(page)
  await expect(page.locator('#who, #role-notes, .guide-chip')).toHaveCount(0)
  // The Manage page, not the "Manager" in the app's own name.
  await expect(page.locator('.guide-intro')).not.toContainText(/Manage(?!r)/)
  const box = page.locator('.guide-editing')
  await expect(
    box.getByRole('heading', { name: 'Want to help improve lesson plans?' }),
  ).toBeVisible()
  await expect(box).toContainText('You will get a short tour of editing when access is given.')
  await box.getByRole('link', { name: 'What I teach' }).click()
  await expect(page).toHaveURL(`${BASE}/what-i-teach`)
  await expect(page.getByRole('heading', { name: 'What do you teach?' })).toBeVisible()
})

test('a Teacher with editing access keeps the full teacher and editing Guide sections', async ({
  page,
}) => {
  await loginAs(page, fx, 'editor')
  await page.goto(`${BASE}/guide`)
  const cards = page.getByRole('navigation', { name: 'Tasks' }).locator('strong')
  await expect(cards).toHaveText([
    'Find and read',
    'Teach a lesson',
    'Adapt a lesson',
    'Talk to colleagues',
    'Who can do what',
    'Working together',
  ])
  await expect(page.getByRole('button', { name: 'Who can do what' })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await expect(
    page.getByRole('button', { name: 'How teachers and administrators work together' }),
  ).toBeVisible()
  await expect(page.locator('#who .guide-chip').first()).toBeVisible()
  await expect(page.locator('.guide-editing')).toHaveCount(0)
})
