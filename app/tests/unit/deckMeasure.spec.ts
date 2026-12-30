/**
 * The slide builder's text measurement (coordination #297, 2026-12-30). Until then it used
 * `@napi-rs/canvas`, whose binary stops with "Illegal instruction" on a processor without AVX, such
 * as the school servers' Celeron N5105, so no presentation could be made there. Mark's
 * `lib/measure.js` now uses HarfBuzz as WebAssembly (`harfbuzzjs`), which runs on every processor.
 * `measure_widths.json` is Mark's `test_measure_widths.json` (upstream bac9344d6): widths the old
 * library gave, as [text, size, bold, italic, width in points].
 */
import { createRequire } from 'node:module'
import { expect, it } from 'vitest'

import known from '../fixtures/lesson3_builder_set_2026-12-25/measure_widths.json'

const require = createRequire(import.meta.url)
const { widthIn } = require('../../src/decks/vendor/generators/presentations/lib/measure.js') as {
  widthIn: (text: string, pt: number, bold?: number | boolean, italic?: number | boolean) => number
}

it(`measures ${known.length} texts exactly as wide as the old library did`, () => {
  for (const [text, pt, bold, italic, width] of known as [string, number, number, number, number][])
    expect(widthIn(text, pt, bold, italic), text).toBe(width / 72)
})

it('gives an empty text no width', () => {
  expect(widthIn('', 20)).toBe(0)
})

it('loads no binary built for one kind of processor', () => {
  expect(Object.keys(require.cache).filter((file) => file.endsWith('.node'))).toEqual([])
})
