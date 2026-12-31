/**
 * The checks inside `takeGuidePicture` (issue 1449), on a page of their own: a picture is refused when a
 * control is missing, invisible or outside the area, or when an arrow does not fit on the screen. The
 * Guide's real pictures are taken in `guidePictures.e2e.spec.ts`.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'
import sharp from 'sharp'

import { takeCommittedPicture, takeGuidePicture } from '../helpers/guidePictures'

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
  // The red circle's edge is to the right of the button, 2 + 24 px out.
  const box = (await edit.boundingBox())!
  const x = Math.round(box.x + box.width + 2 + 24 + 4) - 184
  const y = Math.round(box.y + box.height / 2) - 184
  const at = (y * info.width + x) * info.channels
  expect([...data.subarray(at, at + 3)]).toEqual([0xc8, 0x1e, 0x1e])
  expect((await stat(path)).size).toBeLessThan(100_000)
})

test('leaves out a control close to the area when the margin is small', async ({
  page,
}, testInfo) => {
  const path = testInfo.outputPath('picture.png')
  // Blue, 7 px below the area, like the row of buttons under a version's name.
  await page.addStyleTag({
    content:
      '#box::after { content: ""; position: absolute; inset: 127px 0 -40px; background: #00f }',
  })
  await takeGuidePicture(page, path, {
    area: [page.locator('#box')],
    arrows: [{ line: 1, to: page.getByRole('button', { name: 'Edit' }), from: 'right' }],
    testTag: TAG,
    margin: 4,
  })
  const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true })
  expect([info.width, info.height]).toEqual([408, 128])
  const lastRow = data.subarray((info.height - 1) * info.width * info.channels)
  expect([...new Set(lastRow)]).toEqual([255])
})

for (const from of ['above', 'below', 'left', 'right'] as const) {
  test(`makes room for an arrow that stands ${from} the area`, async ({ page }, testInfo) => {
    const path = testInfo.outputPath('picture.png')
    // As wide and high as the area itself, like a heading's button or the last item of a menu.
    await takeGuidePicture(page, path, {
      area: [page.locator('#box')],
      arrows: [{ line: 1, to: page.locator('#box'), from }],
      testTag: TAG,
    })
    const { width, height } = await sharp(path).metadata()
    const across = from === 'left' || from === 'right'
    expect(across ? height : width).toBe(across ? 152 : 432)
    expect(across ? width : height).toBeGreaterThan(across ? 480 : 200)
  })
}

test('refuses a picture when the control is outside the area', async ({ page }, testInfo) => {
  await expect(
    takeGuidePicture(page, testInfo.outputPath('picture.png'), {
      area: [page.locator('#box')],
      arrows: [{ line: 1, to: page.getByRole('button', { name: 'Elsewhere' }), from: 'right' }],
      testTag: TAG,
    }),
  ).rejects.toThrow(/what arrow 1 points to must be inside/)
})

test('refuses a picture when the arrow does not fit on the screen', async ({ page }, testInfo) => {
  await page.locator('#box').evaluate((el) => (el.style.top = '0'))
  await expect(
    takeGuidePicture(page, testInfo.outputPath('picture.png'), {
      area: [page.locator('#box')],
      arrows: [{ line: 1, to: page.locator('#box'), from: 'above' }],
      testTag: TAG,
    }),
  ).rejects.toThrow(/^arrow 1 must be inside/)
})

// Playwright calls each of these controls visible, and its box is inside the area.
for (const [how, css] of [
  ['see-through', 'button { opacity: 0 }'],
  ['nearly see-through', 'button { opacity: 0.05 }'],
  ['inside something see-through', '#box { opacity: 0 }'],
  ['cut away', 'button { clip-path: inset(50%) }'],
  ['the colour of its background', 'button { color: #eee; background: #eee; border: 0 }'],
  [
    'covered',
    'body::after { content: ""; position: fixed; inset: 0; background: #fff; z-index: 9 }',
  ],
]) {
  test(`refuses a picture when the control is ${how}`, async ({ page }, testInfo) => {
    await page.addStyleTag({ content: css })
    await expect(
      takeGuidePicture(page, testInfo.outputPath('picture.png'), {
        area: [page.locator('#box')],
        arrows: [{ line: 1, to: page.getByRole('button', { name: 'Edit' }), from: 'right' }],
        testTag: TAG,
      }),
    ).rejects.toThrow(/what arrow 1 points to must show in the picture/)
  })
}

test('refuses a picture when a part of the area without an arrow does not show', async ({
  page,
}, testInfo) => {
  await page.addStyleTag({ content: 'body > button { opacity: 0 }' })
  await expect(
    takeGuidePicture(page, testInfo.outputPath('picture.png'), {
      area: [page.locator('#box'), page.getByRole('button', { name: 'Elsewhere' })],
      arrows: [{ line: 1, to: page.getByRole('button', { name: 'Edit' }), from: 'right' }],
      testTag: TAG,
    }),
  ).rejects.toThrow(/the area of the picture must show/)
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

const AGENTD = { AGENTD_DATABASE_URL: 'postgres://coder@/lesson3?host=/run/agentd/pg' }
const CI = { E2E_BASE_URL: 'http://app:3000' }
for (const { who, env, folder, passesNew } of [
  { who: 'agentd', env: AGENTD, folder: 'public', passesNew: false },
  { who: 'CI', env: CI, folder: 'results', passesNew: false },
  // The command in docs/RELEASING.md, which keeps the pictures only when the spec passes.
  {
    who: 'a person who asks for the pictures',
    env: { ...CI, GUIDE_PICTURES_WRITE: '1' },
    folder: 'public',
    passesNew: true,
  },
]) {
  for (const committed of [false, true]) {
    const passes = committed || passesNew
    test(`${passes ? 'passes' : 'fails'} for ${who} when the picture was ${committed ? '' : 'not '}committed, and takes it`, async ({
      page,
    }, testInfo) => {
      const src = '/guide/steps/sample/picture.png'
      const publicFolder = testInfo.outputPath('public')
      if (committed) {
        await mkdir(join(publicFolder, 'guide/steps/sample'), { recursive: true })
        await writeFile(join(publicFolder, src), 'old')
      }
      const taking = takeCommittedPicture(
        page,
        { src, publicFolder, resultsFolder: testInfo.outputPath('results'), env },
        {
          area: [page.locator('#box')],
          arrows: [{ line: 1, to: page.getByRole('button', { name: 'Edit' }), from: 'right' }],
          testTag: TAG,
        },
      )
      if (passes) await taking
      else await expect(taking).rejects.toThrow(`app/public${src} is missing`)
      const taken = await readFile(testInfo.outputPath(folder, src))
      expect((await sharp(taken).metadata()).width).toBe(432)
    })
  }
}
