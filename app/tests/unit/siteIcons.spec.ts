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

  it('serves the same mark as an ICO fallback for a direct /favicon.ico request', () => {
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
      expect(pngSize(ico.subarray(offset, offset + size))).toEqual({ width, height: width })
      sizes.push(width)
    }
    expect(sizes).toEqual([16, 32, 48])
  })

  it('is a self-contained SVG: blue rounded tile, white glyph, no text, fonts or remote links', () => {
    const svg = readText('public/icon.svg')
    expect(svg).toContain('fill="#1f5fa8"')
    expect(svg).toMatch(/<rect[^>]*rx="7"/)
    expect(svg).toContain('fill="#fff"')
    expect(svg).not.toMatch(/<text|font-family|@import|href=|url\(/)
  })
})
