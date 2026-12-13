/**
 * Manage's top-level sections are Activity cards (issue 619): a compact rounded card with a thin outline
 * and a white surface, a small gap between cards, a pale-blue header while open, and a grey disclosure
 * marker on the LEFT of a link-coloured, underlined label. Nested rows are indented under their card and
 * divided by one light rule. Read from the compiled stylesheet, so the declarations are checked where
 * they take effect; the browser spec checks the rendered page.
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
const nestedSection = '.lp-accordion__panel > .lp-accordion'

describe('Manage top-level sections are activity cards', () => {
  it('draws each section as an outlined, rounded, white card', () => {
    const card = declarationsFor(topLevelSection)
    expect(card.get('border')).toBe('1px solid var(--app-border)')
    expect(card.get('border-radius')).toBe('var(--lp-card-radius)')
    expect(card.get('background')).toBe('var(--app-surface)')
    expect(declarationsFor('.lp-accordion').get('--lp-card-radius')).toBe('8px')
  })

  it('separates cards with a small gap, not a rule', () => {
    const gap = declarationsFor('.lp-admin-dash > .lp-accordion + .lp-accordion')
    expect(gap.get('margin-block-start')).toBe('var(--app-space-2)')
    expect(declarationsFor(topLevelSection).get('border-bottom')).toBeUndefined()
  })

  it('gives a closed header no fill and an inner radius one pixel smaller than the card', () => {
    const trigger = declarationsFor(topLevelTrigger)
    expect(trigger.get('background')).toBeUndefined()
    expect(trigger.get('border-radius')).toBe('calc(var(--lp-card-radius) - 1px)')
    // Full-width with inline padding: without border-box the header is wider than its card.
    expect(trigger.get('box-sizing')).toBe('border-box')
  })

  it('fills an open header with the pale blue and squares its bottom corners', () => {
    const palette = declarationsFor('.lp-accordion')
    expect(palette.get('--lp-open-header')).toBe('#daecfc')

    const open = declarationsFor(topLevelOpenTrigger)
    expect(open.get('background')).toBe('var(--lp-open-header)')
    // The header meets the body along its bottom edge, so only its top corners are rounded.
    expect(open.get('border-bottom-left-radius')).toBe('0')
    expect(open.get('border-bottom-right-radius')).toBe('0')

    // Hover on an open header is a deeper blue of the same colour, not the grey closed-row hover.
    const openHover = declarationsFor(`${topLevelOpenTrigger}:hover`)
    expect(openHover.get('background')).toMatch(/color-mix\(.*var\(--lp-open-header\)/)
  })

  it('keeps the expanded body on white, with its own padding', () => {
    const body = declarationsFor(topLevelBody)
    expect(body.get('background')).toBe('var(--app-surface)')
    expect(body.get('padding')).toBe('var(--app-space-3)')
  })

  it('sets the label in the app link colour, underlined, at the 18px card step', () => {
    const trigger = declarationsFor('.lp-accordion__trigger')
    expect(trigger.get('color')).toBe('var(--app-accent)')
    expect(trigger.get('text-decoration')).toBe('underline')

    const topHeading = declarationsFor('.lp-accordion__heading--section')
    expect(topHeading.get('font-size')).toBe('var(--app-list-heading-size)')
  })

  it('puts the marker on the leading edge, not pushed to the right', () => {
    // No `order` and no auto start margin: the span is first in the DOM and first in the row.
    const marker = declarationsFor('.lp-accordion__marker')
    expect(marker.has('order')).toBe(false)
    expect(marker.get('margin-inline-start')).toBeUndefined()
  })

  it('gives every header a 44px minimum at every width, not only on a phone', () => {
    const trigger = declarationsFor('.lp-accordion__trigger')
    expect(trigger.get('min-height')).toBe('var(--app-btn-touch-min-height)')
  })
})

describe('Nested rows under an activity card', () => {
  it('indents each nested row under its card, with no gap above it', () => {
    const nested = declarationsFor(nestedSection)
    expect(nested.get('margin-inline-start')).toBe('var(--app-space-3)')
    expect(nested.get('margin-block-start')).toBeUndefined()
  })

  it('divides nested siblings with one light rule, below the first row only', () => {
    const between = declarationsFor('.lp-accordion__panel > .lp-accordion + .lp-accordion')
    expect(between.get('border-top')).toBe('1px solid var(--app-border)')
  })

  it('keeps a button that opens a nested body clear of its row on a phone (#851)', () => {
    const body = declarationsFor('.lp-accordion__panel > .lp-accordion > .lp-accordion__panel')
    expect(body.get('padding-block-start')).toBe('var(--app-space-1)')
  })

  it('sets nested labels at the 18px sub-region step, at a lighter weight than the card label', () => {
    const nestedHeading = declarationsFor('.lp-accordion__heading')
    expect(nestedHeading.get('font-size')).toBe('var(--app-list-heading-size)')
    expect(nestedHeading.get('font-weight')).toBe('500')
    expect(declarationsFor('.lp-accordion__heading--section').get('font-weight')).toBe('600')
  })
})
