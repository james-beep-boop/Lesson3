import { expect, type Locator, type Page } from '@playwright/test'

/** Check version routing without rendering slides in tests that use synthetic lesson data. */
export async function expectPresentationDownloadRequest(
  page: Page,
  button: Locator,
  expectedPath: string,
) {
  const downloadPath = /\/api\/decks\/\d+\/download\?/
  await page.route(downloadPath, (route) => route.fulfill({ status: 204 }), { times: 1 })
  const [request] = await Promise.all([page.waitForRequest(downloadPath), button.click()])
  expect(request.url()).toBe(new URL(expectedPath, page.url()).href)
  expect(request.method()).toBe('GET')
  expect(request.resourceType()).toBe('fetch')
  await expect(button).toBeEnabled()
}
