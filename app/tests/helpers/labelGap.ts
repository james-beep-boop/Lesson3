/**
 * The password boxes for replacing files sit under their label text with a gap, on a phone and on a
 * computer (#888). Measures the gap at each width, keeps a screenshot of each, and leaves the page
 * at the last width (its height unchanged).
 */
import { expect, type Locator, type TestInfo } from '@playwright/test'

export async function expectGapUnderLabel(
  input: Locator,
  testInfo: TestInfo,
  name: string,
  widths: number[],
) {
  const page = input.page()
  const height = page.viewportSize()!.height
  for (const width of widths) {
    await page.setViewportSize({ width, height })
    const { textBottom, boxTop } = await input.evaluate((box: HTMLInputElement) => {
      // The label's own words, not any box inside it.
      const text = document.createRange()
      text.selectNodeContents(box.labels![0].firstChild!)
      return {
        textBottom: text.getBoundingClientRect().bottom,
        boxTop: box.getBoundingClientRect().top,
      }
    })
    expect(boxTop - textBottom, `gap under the label at ${width}px`).toBeGreaterThanOrEqual(4)
    await page.screenshot({ path: testInfo.outputPath(`${name}-label-gap-${width}.png`) })
  }
}
