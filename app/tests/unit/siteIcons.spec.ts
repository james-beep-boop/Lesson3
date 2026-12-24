/**
 * The tab icon is the same self-hosted mark on both surfaces, and Payload's own favicons are gone.
 *
 * ⚑ WHAT THIS PINS: every URL in SITE_ICONS is a real file in app/public with the MIME type it declares,
 * and the bundled raster files are the sizes the browser asks for (32 px PNG for a 16 CSS px tab at 2x;
 * 16, 32 and 48 px inside favicon.ico). The icon must not depend on an external font or image, so the
 * SVG is checked for neither text nor a remote reference.
 *
 * ⚑ WHAT THIS DOES NOT PIN: that the Dashboard and the App actually declare these icons, and that the
 * URLs answer over HTTP. Those need the built server and are checked in `tests/http/siteIcons.http.spec.ts`.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, it, expect } from 'vitest'
import sharp from 'sharp'

import { SITE_ICONS } from '../../src/app/siteIcons'

const here = dirname(fileURLToPath(import.meta.url))
const appDir = resolve(here, '../..')

const read = (path: string) => readFileSync(resolve(appDir, path))
const readText = (path: string) => read(path).toString('utf8')

/** Width and height from a PNG's IHDR chunk (bytes 16–23). */
function pngSize(buf: Buffer): { width: number; height: number } {
  expect(buf.subarray(1, 4).toString('ascii')).toBe('PNG')
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

describe('SITE_ICONS', () => {
  it('lists the SVG and the 32 px PNG, each as a file in app/public with its real type', () => {
    const declared = SITE_ICONS as Array<{
      url: string
      type: string
      sizes?: string
      media?: string
    }>
    expect(declared.map((icon) => [icon.url, icon.type])).toEqual([
      ['/icon.svg', 'image/svg+xml'],
      ['/icon-32.png', 'image/png'],
    ])
    expect(declared[1]!.sizes).toBe('32x32')
    // No media query: a light and a dark variant would bring Payload's dark-mode split back.
    for (const icon of declared) expect(icon.media).toBeUndefined()

    const png = read('public/icon-32.png')
    expect(pngSize(png)).toEqual({ width: 32, height: 32 })
  })

  it('serves the same B mark in each PNG entry of the ICO fallback', async () => {
    const ico = read('public/favicon.ico')
    expect(ico.readUInt16LE(0)).toBe(0)
    expect(ico.readUInt16LE(2)).toBe(1) // icon, not cursor
    const count = ico.readUInt16LE(4)
    const sizes: number[] = []
    for (let i = 0; i < count; i++) {
      const entry = 6 + i * 16
      const width = ico.readUInt8(entry) || 256
      const offset = ico.readUInt32LE(entry + 12)
      const size = ico.readUInt32LE(entry + 8)
      const png = ico.subarray(offset, offset + size)
      expect(pngSize(png)).toEqual({ width, height: width })
      const { data, info } = await sharp(png)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      const x = Math.floor(width / 2)
      const y = Math.round((7 * width) / 32)
      const pixel = [...data.subarray((y * info.width + x) * 3, (y * info.width + x + 1) * 3)]
      expect(pixel, `${width} px B top bar`).toEqual([255, 255, 255])
      sizes.push(width)
    }
    expect(sizes).toEqual([16, 32, 48])
  })

  it('is a self-contained SVG: blue rounded tile, white glyph, no text, fonts or remote links', () => {
    const svg = readText('public/icon.svg')
    expect(svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#1f5fa8"/><path fill="#fff" d="M6.96 25.5V6.5H16.68Q20.42 6.5 22.27 7.87Q24.12 9.24 24.12 11.47Q24.12 12.93 23.36 14.02Q22.68 14.97 21.54 15.59Q21.73 15.65 21.89 15.7Q23.38 16.33 24.21 17.48Q25.04 18.63 25.04 20.29Q25.04 22.76 23.04 24.13Q21.05 25.5 17.22 25.5ZM12.28 21.62H16.79Q18.17 21.62 18.89 21.14Q19.61 20.67 19.61 19.69Q19.61 18.71 18.89 18.24Q18.17 17.76 16.79 17.76H12.28ZM12.28 14.05H15.97Q17.33 14.05 18.01 13.58Q18.69 13.12 18.69 12.2Q18.69 11.28 18.01 10.83Q17.33 10.38 15.97 10.38H12.28Z"/></svg>',
    )
    expect(svg).toContain('fill="#1f5fa8"')
    expect(svg).toMatch(/<rect[^>]*rx="7"/)
    expect(svg).toContain('fill="#fff"')
    expect(svg).not.toMatch(/<text|font-family|@import|href=|url\(/)
  })

  it('renders the white B on the PNG icon', async () => {
    const png = read('public/icon-32.png')
    const { data, info } = await sharp(png)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    const pixel = (x: number, y: number) => [
      ...data.subarray((y * info.width + x) * 3, (y * info.width + x + 1) * 3),
    ]

    // The B reaches the top center of the tile.
    expect(pixel(16, 7)).toEqual([255, 255, 255])
    expect(pixel(8, 8)).toEqual([255, 255, 255])
  })
})
