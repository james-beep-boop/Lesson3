/**
 * Manage's top-level list is one flat white list (issue 613): a hairline under each row, no box, no
 * closed-row fill, and a pale blue header only while a section is open. Read from the compiled
 * stylesheet, so the declarations are checked where they take effect; the browser spec checks the
 * rendered page.
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import postcss from 'postcss'
import * as sass from 'sass'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const adminCss = sass.compile(resolve(here, '../../src/app/(payload)/custom.scss')).css
const adminRoot = postcss.parse(adminCss)

// Quotes differ between the source and Sass's output, so compare selectors without them.
const normalise = (selector: string) => selector.replace(/['"]/g, '').replace(/\s+/g, ' ').trim()

/** Every declaration that any rule with exactly this selector sets, last one wins. */
function declarationsFor(selector: string): Map<string, string> {
  const wanted = normalise(selector)
  const declarations = new Map<string, string>()
  adminRoot.walkRules((rule) => {
    if (!rule.selectors.map(normalise).includes(wanted)) return
    rule.walkDecls((decl) => {
      declarations.set(decl.prop, decl.value.replace(/\s+/g, ' ').trim())
    })
  })
  return declarations
}

const topLevelSection = '.lp-admin-dash > .lp-accordion'
const topLevelTrigger = `${topLevelSection} > .lp-accordion__heading > .lp-accordion__trigger`
const topLevelOpenTrigger = `${topLevelTrigger}[aria-expanded='true']`
const topLevelBody = `${topLevelSection} > .lp-accordion__panel`

describe('Manage top-level list is flat', () => {
  it('draws one rule under each top-level row and no box around it', () => {
    const section = declarationsFor(topLevelSection)
    expect(section.get('border-bottom')).toBe('1px solid var(--app-border)')
    // A box is an outline, a radius or a gap between rows. None of them belong on a flat list.
    for (const prop of ['border', 'border-top', 'border-radius', 'margin-block-start']) {
      expect(section.has(prop), `${prop} must not be set on a top-level row`).toBe(false)
    }
  })

  it('gives a closed top-level row no fill of its own', () => {
    // The base trigger is transparent; its soft fill is the hover state only, so rows at rest share
    // one white background rather than each carrying a grey band.
    const trigger = declarationsFor(topLevelTrigger)
    expect(trigger.get('background')).toBeUndefined()
    expect(trigger.get('border-radius')).toBe('0')
    // Full-width with inline padding: without border-box the Upload row is wider than its list.
    expect(trigger.get('box-sizing')).toBe('border-box')
  })

  it('fills an open top-level header with the pale blue, distinct from its hover', () => {
    const palette = declarationsFor('.lp-accordion')
    expect(palette.get('--lp-open-header')).toBe('#daecfc')

    const open = declarationsFor(topLevelOpenTrigger)
    expect(open.get('background')).toBe('var(--lp-open-header)')

    // Hover on an open header is a deeper blue of the same colour, not the grey closed-row hover.
    const openHover = declarationsFor(`${topLevelOpenTrigger}:hover`)
    expect(openHover.get('background')).toMatch(/color-mix\(.*var\(--lp-open-header\)/)
  })

  it('keeps the expanded body on white, with its own padding', () => {
    const body = declarationsFor(topLevelBody)
    expect(body.get('background')).toBe('var(--app-surface)')
    expect(body.get('padding')).toBe('var(--app-space-3)')
  })
})
