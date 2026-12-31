/**
 * The checks inside `takeGuidePicture` (issue 1449), on a page of their own: a picture is refused when a
 * control is missing, or when an arrow or its control is not wholly inside it. The Guide's real
 * pictures are taken in `guidePictures.e2e.spec.ts`.
 */
import { stat } from 'node:fs/promises'

import { expect, test } from '@playwright/test'
import sharp from 'sharp'

import { takeGuidePicture } from '../helpers/guidePictures'

test.use({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 })

const TAG = 'ZZ_TEST_1_'

test.beforeEach(async ({ page }) => {
  await page.setContent(`
    <div id="box" style="position:absolute;left:200px;top:200px;width:400px;height:120px;background:#eee">
      <button style="position:absolute;left:150px;top:40px">${TAG}Edit</button>
    </div>
    <button style="position:absolute;left:900px;top:600px">Elsewhere</button>
    <button hidden>Hidden</button>`)
})

test('saves the area at full size, with the arrow drawn and the test tag gone', async ({
  page,
}, testInfo) => {
  const path = testInfo.outputPath('picture.png')
  const edit = page.getByRole('button', { name: 'Edit' })
  await takeGuidePicture(page, path, {
    area: [page.locator('#box')],
    arrows: [{ line: 2, to: edit, from: 'right' }],
    testTag: TAG,
  })
  await expect(edit).toHaveText('Edit')
  const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true })
  expect([info.width, info.height]).toEqual([432, 152])
  // The red circle's edge is to the right of the button, 2 + 34 px out.
  const box = (await edit.boundingBox())!
  const x = Math.round(box.x + box.width + 2 + 34 + 4) - 184
  const y = Math.round(box.y + box.height / 2) - 184
  const at = (y * info.width + x) * info.channels
  expect([...data.subarray(at, at + 3)]).toEqual([0xc8, 0x1e, 0x1e])
  expect((await stat(path)).size).toBeLessThan(100_000)
})

for (const [what, name, from, message] of [
  ['the control is outside the picture', 'Elsewhere', 'left', /arrow 1 must be inside/],
  ['the arrow leaves the picture', 'Edit', 'above', /arrow 1 must be inside/],
] as const) {
  test(`refuses a picture when ${what}`, async ({ page }, testInfo) => {
    await expect(
      takeGuidePicture(page, testInfo.outputPath('picture.png'), {
        area: [page.locator('#box')],
        room: { above: 0 },
        arrows: [{ line: 1, to: page.getByRole('button', { name }), from }],
        testTag: TAG,
      }),
    ).rejects.toThrow(message)
  })
}

test('refuses a picture when only the control is outside it', async ({ page }, testInfo) => {
  await expect(
    takeGuidePicture(page, testInfo.outputPath('picture.png'), {
      area: [page.locator('#box')],
      // The arrow stands left of the button at x 900, so it fits; the button itself does not.
      room: { right: 300, below: 400 },
      arrows: [{ line: 1, to: page.getByRole('button', { name: 'Elsewhere' }), from: 'left' }],
      testTag: TAG,
    }),
  ).rejects.toThrow(/what arrow 1 points to must be inside/)
})

test('refuses a picture when a control is not on the screen', async ({ page }, testInfo) => {
  test.setTimeout(20_000)
  await expect(
    takeGuidePicture(page, testInfo.outputPath('picture.png'), {
      area: [page.locator('#box')],
      arrows: [{ line: 3, to: page.getByText('Hidden'), from: 'left' }],
      testTag: TAG,
    }),
  ).rejects.toThrow(/what arrow 3 points to/)
})
