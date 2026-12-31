/**
 * Takes one picture for a step-by-step Guide page (issue 1449): draws an arrow with a numbered circle
 * to each control on the live page, then saves the area around them at full size.
 *
 * The picture is the asked-for area, made larger where an arrow needs the space. It fails unless
 * every control is on the screen and inside that area, every arrow is wholly on the screen, and the
 * controls really show in the picture, so a moved, missing or invisible control stops CI instead of
 * leaving a wrong picture in the Guide.
 */
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { expect, type Locator, type Page } from '@playwright/test'
import sharp from 'sharp'

import { writesGuidePictures } from './e2eConfig'

type Side = 'above' | 'below' | 'left' | 'right'

/** The number is the line of the step the arrow goes with; `from` is where its circle stands. */
interface GuideArrow {
  line: number
  to: Locator
  from: Side
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}

async function boxOf(locator: Locator, what: string): Promise<Box> {
  await expect(locator, what).toBeVisible()
  return (await locator.boundingBox())!
}

function expectInside(inner: Box, outer: Box, what: string) {
  const inside =
    inner.width > 0 &&
    inner.height > 0 &&
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  expect(
    inside,
    `${what} must be inside the picture: ${JSON.stringify(inner)} in ${JSON.stringify(outer)}`,
  ).toBe(true)
}

/** The smallest box of whole pixels around all of these, with a margin, cut at the window's edge. */
function around(boxes: Box[], window: { width: number; height: number }, margin: number): Box {
  const x = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.x)) - margin))
  const y = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.y)) - margin))
  const right = Math.ceil(Math.max(...boxes.map((b) => b.x + b.width)) + margin)
  const bottom = Math.ceil(Math.max(...boxes.map((b) => b.y + b.height)) + margin)
  return {
    x,
    y,
    width: Math.min(right, window.width) - x,
    height: Math.min(bottom, window.height) - y,
  }
}

/** Takes the test tag out of the names on the page, which only fixture clean-up needs. */
const hideTestTag = (page: Page, tag: string) =>
  page.evaluate((text) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (node.nodeValue?.includes(text)) node.nodeValue = node.nodeValue.replaceAll(text, '')
    }
  }, tag)

/** The red, green and blue values of one part of the picture, which starts at `clip` on the screen. */
const pixelsOf = (picture: Buffer, clip: Box, part: Box) =>
  sharp(picture)
    .extract({
      left: part.x - clip.x,
      top: part.y - clip.y,
      width: part.width,
      height: part.height,
    })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer()

/**
 * Fails unless the picture shows this control. `toBeVisible` passes for a control that is see-through,
 * covered, or the colour of its background, so this takes the picture again without the control and
 * expects a clear difference. (`opacity`, because `visibility` would take the focus out of a field.)
 */
async function expectShows(
  page: Page,
  {
    picture,
    clip,
    locator,
    part,
    what,
  }: {
    picture: Buffer
    clip: Box
    locator: Locator
    part: Box
    what: string
  },
) {
  const style = await locator.getAttribute('style')
  await locator.evaluate((el) => {
    const { style } = el as HTMLElement
    style.setProperty('transition', 'none', 'important')
    style.setProperty('opacity', '0', 'important')
  })
  const without = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' })
  await locator.evaluate((el, was) => {
    if (was === null) el.removeAttribute('style')
    else el.setAttribute('style', was)
  }, style)

  const [a, b] = await Promise.all([pixelsOf(picture, clip, part), pixelsOf(without, clip, part)])
  let changed = 0
  for (let i = 0; i < a.length; i += 3) {
    if ([0, 1, 2].some((c) => Math.abs(a[i + c] - b[i + c]) > 64)) changed++
  }
  // One short word is well over 20 dark pixels.
  expect(changed, `${what} must show in the picture`).toBeGreaterThan(20)
}

/** Draws the arrows over the page and returns the box each one fills. Runs in the browser. */
function drawArrows(arrows: { line: number; from: Side; box: Box }[]): Box[] {
  const RADIUS = 14
  const LENGTH = 24
  const HEAD = 10
  const add = (parent: Element, name: string, attributes: Record<string, string | number>) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', name)
    for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, String(value))
    parent.append(el)
    return el
  }
  const svg = add(document.documentElement, 'svg', {
    style:
      'position:fixed;top:0;left:0;width:100%;height:100%;z-index:2147483647;pointer-events:none',
  })
  return arrows.map(({ line, from, box }) => {
    // The arrow ends 2 px from the middle of the control's edge and starts `LENGTH` further out.
    const [dx, dy] = { above: [0, -1], below: [0, 1], left: [-1, 0], right: [1, 0] }[from]
    const tipX = box.x + box.width / 2 + dx * (box.width / 2 + 2)
    const tipY = box.y + box.height / 2 + dy * (box.height / 2 + 2)
    const at = (out: number, across = 0) =>
      `${tipX + dx * out + dy * across},${tipY + dy * out + dx * across}`
    const group = add(svg, 'g', {})
    // White first, a little wider, so the arrow shows on any background.
    for (const [colour, extra] of [
      ['#fff', 3],
      ['#c81e1e', 0],
    ] as const) {
      const paint = { fill: colour, stroke: colour, 'stroke-width': extra }
      add(group, 'path', {
        d: `M${at(HEAD)} L${at(LENGTH)}`,
        stroke: colour,
        'stroke-width': 4 + extra,
      })
      add(group, 'path', { d: `M${at(0)} L${at(HEAD, 7)} L${at(HEAD, -7)} Z`, ...paint })
      const [cx, cy] = at(LENGTH + RADIUS).split(',')
      add(group, 'circle', { cx, cy, r: RADIUS, ...paint })
      if (extra) continue
      add(group, 'text', {
        x: cx,
        y: cy,
        fill: '#fff',
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        style: 'font:700 16px Arial,Helvetica,sans-serif',
      }).textContent = String(line)
    }
    const { x, y, width, height } = group.getBoundingClientRect()
    return { x, y, width, height }
  })
}

export async function takeGuidePicture(
  page: Page,
  path: string,
  {
    area,
    arrows,
    testTag,
    margin = 16,
  }: {
    /** What the picture shows: the smallest box around all of these, cut at the window's edge. */
    area: Locator[]
    arrows: GuideArrow[]
    /** Text that must not show: the tag the fixtures put on every name (`MARK`). */
    testTag: string
    /** The space around it all, in pixels. Smaller where other controls stand close to the area. */
    margin?: number
  },
): Promise<void> {
  await hideTestTag(page, testTag)
  // `next dev`, which agentd runs, puts its own badge in the corner of every page.
  await page.evaluate(() => {
    const badge = document.querySelector<HTMLElement>('nextjs-portal')
    if (badge) badge.style.display = 'none'
  })
  await page.evaluate(() => document.fonts.ready)

  const areas = await Promise.all(area.map((locator) => boxOf(locator, 'the area of the picture')))
  const targets = await Promise.all(
    arrows.map(async ({ line, from, to }) => ({
      line,
      from,
      box: await boxOf(to, `what arrow ${line} points to`),
    })),
  )
  const drawn = await page.evaluate(drawArrows, targets)

  const window = page.viewportSize()!
  const areaClip = around(areas, window, margin)
  const clip = around([...areas, ...drawn], window, margin)
  drawn.forEach((box, i) => {
    expectInside(box, clip, `arrow ${targets[i].line}`)
    // Against the area alone: a control that moved out of it must not be let in by its own arrow.
    expectInside(targets[i].box, areaClip, `what arrow ${targets[i].line} points to`)
  })
  expect((await page.locator('body').innerText()).toLowerCase()).not.toContain(
    testTag.toLowerCase(),
  )

  const picture = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' })
  const shown = [
    ...arrows.map(({ line, to }, i) => ({
      locator: to,
      box: targets[i].box,
      what: `what arrow ${line} points to`,
    })),
    ...area.map((locator, i) => ({ locator, box: areas[i], what: 'the area of the picture' })),
  ]
  for (const { locator, box, what } of shown) {
    await expectShows(page, { picture, clip, locator, part: around([box], window, margin), what })
  }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, await sharp(picture).png({ palette: true, effort: 10 }).toBuffer())
}

/**
 * Takes the picture a Guide page shows at `src`, into `publicFolder` or `resultsFolder`
 * (`writesGuidePictures`), then fails if the picture was not in `publicFolder` before. Looking first
 * matters in agentd's browser check, which writes there and then throws the new file away (issue 1450).
 *
 * A person who sets `GUIDE_PICTURES_WRITE=1` is making the pictures to commit, so a new one passes: the
 * command in `docs/RELEASING.md` keeps the pictures only when this spec passes.
 */
export async function takeCommittedPicture(
  page: Page,
  {
    src,
    publicFolder,
    resultsFolder,
    env,
  }: {
    src: string
    publicFolder: string
    resultsFolder: string
    env: Record<string, string | undefined>
  },
  shot: Parameters<typeof takeGuidePicture>[2],
): Promise<void> {
  const committed = existsSync(join(publicFolder, src))
  const folder = writesGuidePictures(env) ? publicFolder : resultsFolder
  await takeGuidePicture(page, join(folder, src), shot)
  expect(
    committed || env.GUIDE_PICTURES_WRITE === '1',
    `app/public${src} is missing. Commit the picture this test has just taken.`,
  ).toBe(true)
}
