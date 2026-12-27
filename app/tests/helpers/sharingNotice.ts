import { expect, type Page } from '@playwright/test'

export async function expectSharingNotice(page: Page) {
  const notice = page.locator('.disc-notice').filter({
    hasText: "Do not write learners' names or ID numbers here.",
  })
  await expect(notice).toBeVisible()
  await expect(notice).toHaveText(
    "Do not write learners' names or ID numbers here. Posts and messages can be read at other " +
      'schools and are kept in backups away from the school.',
  )
}
