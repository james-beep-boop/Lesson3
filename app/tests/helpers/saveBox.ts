import type { Page } from '@playwright/test'

/** The box that asks why, over the editor (issues 1295 and 1296). */
export const saveBox = (page: Page) => page.getByRole('dialog', { name: 'Save as new version' })

/** The box's own Save button. It has the name of the bar's button, which stays behind the box. */
export const saveBoxButton = (page: Page) =>
  saveBox(page).getByRole('button', { name: 'Save as new version' })

/** Save a lesson plan or a presentation from its bar, without a reason. */
export async function saveVersion(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Save as new version' }).click()
  await saveBoxButton(page).click()
}
