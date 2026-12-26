import { readFile } from 'node:fs/promises'
import { expect, type Locator, type Page } from '@playwright/test'

/**
 * Press a download button and return the saved file. The file must be asked for with a `fetch`: a
 * link download works in Chromium but fails in Safari (issue 1109). `path` is the start of the
 * file's address.
 */
export async function fetchedDownload(
  page: Page,
  button: Locator,
  path: string,
  method: 'GET' | 'POST' = 'GET',
) {
  const address = new URL(path, page.url()).href
  const timeout = 90_000
  const [download, request] = await Promise.all([
    page.waitForEvent('download', { timeout }),
    page.waitForRequest((sent) => sent.method() === method && sent.url().startsWith(address), {
      timeout,
    }),
    button.click(),
  ])
  expect(request.resourceType()).toBe('fetch')
  return {
    path: new URL(request.url()).pathname,
    filename: download.suggestedFilename(),
    bytes: await readFile(await download.path()),
  }
}
