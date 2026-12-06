/**
 * Issue 621, stylesheet half (the browser half is in `tests/e2e/compactShareSafari.e2e.spec.ts`, and
 * the served-production half in `tests/http/safariTextSize.http.spec.ts`).
 *
 *  - iOS Safari text sizing. Next.js 16.4.6 / Turbopack drops `-webkit-text-size-adjust` from a rule
 *    that also has the standard declaration, so iOS WebKit stayed at `auto` and inflated headings in
 *    phone landscape. Both shared stylesheets now repeat the prefixed form in its own `@supports`
 *    block, which survives the build. The standard declaration stays, and neither uses `none`.
 *    The last describe below runs Next's own CSS minifier over the two sheets with Next's default
 *    browser targets, so a regression that the build would reintroduce fails here, with no server.
 *  - The lesson Share menu is ~312px wide, clamped to the screen with gutters, and each document row
 *    is a grid: label left, buttons in a right-aligned column, notices underneath.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import postcss from 'postcss'
import * as sass from 'sass'
import { beforeAll, describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const frontendCss = readFileSync(resolve(here, '../../src/app/(frontend)/styles.css'), 'utf8')
const adminCss = sass.compile(resolve(here, '../../src/app/(payload)/custom.scss')).css

/** Declarations on `html` rules, keyed by the enclosing at-rule ('' for none). */
function htmlDeclarations(css: string): { at: string; prop: string; value: string }[] {
  const out: { at: string; prop: string; value: string }[] = []
  postcss.parse(css).walkRules((rule) => {
    if (!rule.selectors.includes('html')) return
    const parent = rule.parent
    const at = parent?.type === 'atrule' ? `@${parent.name} ${parent.params}` : ''
    rule.walkDecls((d) => {
      out.push({ at, prop: d.prop, value: d.value })
    })
  })
  return out
}

describe('iOS Safari text sizing (issue 621)', () => {
  for (const [surface, css] of [
    ['frontend styles.css', frontendCss],
    ['admin custom.scss', adminCss],
  ] as const) {
    it(`${surface} repeats the prefixed 100% in its own @supports block`, () => {
      const decls = htmlDeclarations(css)
      expect(decls).toContainEqual({
        at: '@supports (-webkit-text-size-adjust: 100%)',
        prop: '-webkit-text-size-adjust',
        value: '100%',
      })
      // The standard form stays, and nothing turns the adjustment off (`none` blocks zoom in older
      // Safari).
      expect(decls).toContainEqual({ at: '', prop: 'text-size-adjust', value: '100%' })
      expect(decls.filter((d) => /text-size-adjust$/.test(d.prop) && d.value !== '100%')).toEqual(
        [],
      )
    })
  }
})

describe('lesson Share menu layout (issue 621)', () => {
  const rules: Record<string, Record<string, string>> = {}
  postcss.parse(frontendCss).walkRules((rule) => {
    if (rule.parent?.type === 'atrule') return
    for (const sel of rule.selectors) {
      rules[sel] ??= {}
      rule.walkDecls((d) => {
        rules[sel][d.prop] = d.value
      })
    }
  })

  it('is about 312px wide, clamped to the screen with gutters', () => {
    expect(rules['.share-menu'].width).toBe('19.5rem')
    expect(rules['.share-menu']['max-width']).toBe('calc(100vw - 2 * var(--app-content-pad-sm))')
    // A min-width would widen it past the screen on a very narrow phone.
    expect(rules['.share-menu']['min-width']).toBeUndefined()
  })

  it('keeps each document label left and its buttons in a right-aligned column', () => {
    const item = rules['.share-menu .doc-strip-item']
    expect(item.display).toBe('grid')
    expect(item['grid-template-columns']).toBe('minmax(0, 1fr) fit-content(60%)')
    const buttons = rules['.share-menu .doc-strip-item .doc-buttons']
    expect(buttons['justify-self']).toBe('end')
    expect(buttons['justify-content']).toBe('flex-end')
    expect(buttons['flex-wrap']).toBe('wrap')
    expect(rules['.share-menu .doc-strip-label']['overflow-wrap']).toBe('anywhere')
    expect(rules['.share-menu .doc-strip-note']['grid-column']).toBe('1 / -1')
  })
})

// Next's bundled Lightning CSS, the minifier its production build runs. These are internal modules
// (no public API), so the test fails loudly if a Next upgrade moves them.
const require = createRequire(import.meta.url)
type Lightning = {
  transform(options: {
    filename: string
    code: Buffer
    minify: boolean
    targets: Record<string, number>
  }): { code: Uint8Array }
}
const swc = require('next/dist/build/swc') as {
  loadBindings(): Promise<void>
  getBindingsSync(): { css: { lightning: Lightning } }
}
const MODERN_TARGETS: string[] = require('next/dist/shared/lib/modern-browserslist-target')

/** Lightning CSS takes `{ browser: major << 16 | minor << 8 | patch }`, the lowest version per browser. */
function lightningTargets(list: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const entry of list) {
    const [name, version] = entry.split(' ')
    const [major, minor = 0, patch = 0] = version.split('.').map(Number)
    const digit = (major << 16) | (minor << 8) | patch
    if (out[name] == null || digit < out[name]) out[name] = digit
  }
  return out
}

describe('production CSS minifier keeps the iOS Safari declaration (issue 621)', () => {
  let lightning: Lightning
  beforeAll(async () => {
    await swc.loadBindings()
    lightning = swc.getBindingsSync().css.lightning
  })

  for (const [surface, css] of [
    ['frontend styles.css', frontendCss],
    ['admin custom.scss', adminCss],
  ] as const) {
    it(`${surface} keeps both 100% declarations after minifying with Next's targets`, () => {
      const out = lightning.transform({
        filename: surface,
        code: Buffer.from(css),
        minify: true,
        targets: lightningTargets(MODERN_TARGETS),
      })
      const minified = Buffer.from(out.code).toString()
      // `[{;]` anchors each declaration to its rule, as in the served-CSS spec. The prefixed form
      // must survive too: iOS WebKit reads only that one.
      expect(minified).toMatch(/[{;]-webkit-text-size-adjust:100%/)
      expect(minified).toMatch(/[{;]text-size-adjust:100%/)
      expect(minified).not.toMatch(/text-size-adjust:none/)
    })
  }
})
