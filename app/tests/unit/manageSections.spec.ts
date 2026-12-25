/**
 * Manage's open/close sections are the lesson page's boxes (issue 1116): a grey bar with a ▸/▾ marker and a
 * bold black label at body size, 6px corners, 12px between boxes. They share the lesson page's own rules
 * (`.doc-disclosure`), so this pins the sharing, and that Manage's stylesheet does not restyle them.
 * The browser spec compares the two rendered pages.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import postcss from 'postcss'
import * as sass from 'sass'
import { describe, expect, it } from 'vitest'

const app = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/app')
const site = postcss.parse(readFileSync(resolve(app, '(frontend)/styles.css'), 'utf8'))
const manage = postcss.parse(sass.compile(resolve(app, 'app-manage.scss')).css)

const normalise = (selector: string) => selector.replace(/['"]/g, '').replace(/\s+/g, ' ').trim()

/** Every declaration that any rule with exactly this selector sets, last one wins. */
function declarationsFor(root: postcss.Root, selector: string): Map<string, string> {
  const declarations = new Map<string, string>()
  root.walkRules((rule) => {
    if (!rule.selectors.map(normalise).includes(normalise(selector))) return
    rule.walkDecls((decl) => {
      declarations.set(decl.prop, decl.value)
    })
  })
  return declarations
}

describe('Manage’s sections', () => {
  it('draw a lesson page box: grey bar, muted marker, 44px at every width', () => {
    const bar = declarationsFor(site, '.doc-disclosure__title')
    expect(bar.get('background')).toBe('var(--bg-soft)')
    expect(bar.get('font-weight')).toBe('600')
    expect(bar.get('min-height')).toBe('var(--app-btn-touch-min-height)')
    expect(declarationsFor(site, '.doc-disclosure').get('border-radius')).toBe('var(--radius)')
  })

  it('turn the marker, and rule off the body, when the button says it is open', () => {
    const open = ".doc-disclosure__title[aria-expanded='true']"
    expect(declarationsFor(site, `${open}::before`).get('content')).toBe("'▾' / ''")
    expect(declarationsFor(site, open).get('border-bottom')).toBe('1px solid var(--line)')
  })

  it('add only a full-width button, black at body size, with no fill or underline of their own', () => {
    const button = declarationsFor(manage, '.lp-accordion__trigger')
    expect(button.get('width')).toBe('100%')
    expect(button.get('color')).toBe('var(--app-text)')
    for (const prop of ['background', 'text-decoration', 'min-height', 'padding', 'border-radius'])
      expect(button.has(prop), prop).toBe(false)
    const heading = declarationsFor(manage, '.lp-accordion__heading')
    expect(heading.get('font-size')).toBe('var(--app-body-size)')
    expect(heading.get('font-weight')).toBe('600')
  })

  it('sit 12px apart, and a closed one hides its body', () => {
    const gap = declarationsFor(manage, '.lp-accordion:not(:first-child)')
    expect(gap.get('margin-block-start')).toBe('var(--app-space-2)')
    expect(declarationsFor(manage, '.lp-accordion__panel[hidden]').get('display')).toBe('none')
  })
})
