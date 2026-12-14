import { test, expect, type Page } from '@playwright/test'

import { loginAs } from '../helpers/e2e'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

/**
 * The account menu (issue 857): no "Editing access" line, the Administrator line kept, the four
 * left-hand rows lined up, and a footer that is only the version label. Checked at a desktop and a
 * phone width, on the frontend header (Teacher) and on the admin header (Subject-grade administrator).
 */

let fx: RoleFixture

test.beforeAll(async () => {
  fx = await setupRoleFixture()
})

test.afterAll(async () => {
  await fx?.teardown()
})

async function openMenu(page: Page) {
  await page.getByRole('button', { name: /^Account menu/ }).click()
  return page.locator('.user-menu__dropdown')
}

/** The left edge of the first text in each row. Measured on the text, so a button's own padding counts. */
async function rowTextLefts(page: Page) {
  return page.locator('.user-menu__dropdown').evaluate((dropdown) => {
    const rows = dropdown.querySelectorAll<HTMLElement>(
      ':scope > button.user-menu__item, :scope > a.user-menu__item, :scope > button.user-menu__logout',
    )
    return Array.from(rows, (row) => {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      let text: Node | null = walker.nextNode()
      while (text && !text.textContent?.trim()) text = walker.nextNode()
      const range = document.createRange()
      range.selectNodeContents(text!)
      return { label: row.textContent?.trim() ?? '', left: range.getBoundingClientRect().left }
    })
  })
}

for (const width of [1280, 390]) {
  test(`at ${width}px, the menu rows line up and the footer is the version alone`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    await loginAs(page, fx, 'teacher')
    const menu = await openMenu(page)

    const rows = await rowTextLefts(page)
    const labels = rows.map((r) => r.label)
    expect(labels).toEqual(
      expect.arrayContaining(['Change display name', 'Messages', 'What I teach', 'Log Out']),
    )
    const lefts = rows.map((r) => r.left)
    expect(Math.max(...lefts) - Math.min(...lefts), JSON.stringify(rows)).toBeLessThanOrEqual(1)

    const footer = menu.locator('.user-menu__version')
    await expect(footer).toHaveText(/^(Version|Build)/)
    await expect(footer).not.toContainText('ARES Lesson Plans')
  })
}

test('a Teacher with editing access sees no Editing access line', async ({ page }) => {
  await loginAs(page, fx, 'editor')
  const menu = await openMenu(page)
  await expect(menu.locator('.user-menu__type')).toHaveText('Teacher')
  await expect(menu).not.toContainText('Editing access')
})

test('a Subject-grade administrator still sees the Administrator line', async ({ page }) => {
  await loginAs(page, fx, 'subjectAdmin')
  const menu = await openMenu(page)
  await expect(menu.locator('.user-menu__scope')).toHaveText(/^Administrator: /)
  await expect(menu).not.toContainText('Editing access')
})
