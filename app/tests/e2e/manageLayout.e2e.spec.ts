/**
 * Manage is drawn like the lesson page (issue 1116): the same title, the same column, and the same
 * open/close box, at desktop and phone widths. Compares the two rendered pages, so a change to one
 * that misses the other fails here.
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

/** Where the page's title, heading row and first open/close box are, and how they are drawn. */
async function measure(page: Page) {
  const box = page.locator('.doc-disclosure').first()
  await expect(box).toBeVisible()
  return page.evaluate(() => {
    const rect = (el: Element) => {
      const { left, width } = el.getBoundingClientRect()
      return { left, width }
    }
    const style = (el: Element, props: string[], pseudo?: string) => {
      const computed = getComputedStyle(el, pseudo)
      return Object.fromEntries(props.map((prop) => [prop, computed.getPropertyValue(prop)]))
    }
    const heading = document.querySelector('.page-heading')!
    const title = heading.querySelector('h1')!
    const box = document.querySelector('.doc-disclosure')!
    const bar = box.querySelector('.doc-disclosure__title')!
    return {
      titleLeft: title.getBoundingClientRect().left,
      title: style(title, ['font-size', 'font-weight', 'color']),
      column: rect(heading),
      box: rect(box),
      outline: style(box, ['border-top-width', 'border-top-color', 'border-radius']),
      bar: style(bar, [
        'background-color',
        'color',
        'font-size',
        'font-weight',
        'padding-left',
        'text-decoration-line',
      ]),
      marker: style(bar, ['color', 'font-size'], '::before'),
      sideways: document.documentElement.scrollWidth - window.innerWidth,
    }
  })
}

for (const width of [1280, 390]) {
  test(`Manage lines up with the lesson page at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 })
    await loginAs(page, fx, 'siteAdmin')

    await page.goto(`${BASE}/lessons/${fx.plan.id}`)
    const lesson = await measure(page)
    await page.goto(`${BASE}/manage`)
    const manage = await measure(page)
    await testInfo.attach(`manage-${width}px`, {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    })

    expect(manage).toEqual(lesson)
    expect(manage.titleLeft).toBe(width === 390 ? 16 : 180)
    for (const bar of await page.locator('.doc-disclosure__title:visible').all())
      expect((await bar.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(manage.sideways).toBe(0)
  })
}
