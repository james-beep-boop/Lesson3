import type { Page } from '@playwright/test'

/** The box that asks why, over the presentation editor (issue 1295). */
export const saveBox = (page: Page) => page.getByRole('dialog', { name: 'Save as new version' })

/** Save a presentation from its bar, without a reason. */
export async function savePresentation(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Save as new version' }).click()
  await saveBox(page).getByRole('button', { name: 'Save as new version' }).click()
}
