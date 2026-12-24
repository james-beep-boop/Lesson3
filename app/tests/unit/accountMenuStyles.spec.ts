/**
 * The account menu's rows line up (issue 857). "Messages" and "What I teach" are links with no side
 * padding; "Change display name" and "Log Out" are buttons, and a browser gives a button 6px of side
 * padding by default. Both button rules must reset it, or those two rows sit 6px in from the others.
 * The browser check is in `tests/e2e/accountMenu.e2e.spec.ts`; this reads the compiled stylesheet.
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import postcss from 'postcss'
import * as sass from 'sass'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const chrome = postcss.parse(sass.compile(resolve(here, '../../src/app/app-chrome.scss')).css)

/** Every declaration set on `selector`: by the rules for every width, or by the phone rules alone. */
function declaredFor(selector: string, { phone = false } = {}) {
  const decl = new Map<string, string>()
  chrome.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return
    const media = rule.parent?.type === 'atrule' ? (rule.parent as postcss.AtRule).params : ''
    if (/max-width:\s*640px/.test(media) !== phone) return
    rule.walkDecls((d) => {
      decl.set(d.prop, d.value)
    })
  })
  return decl
}

describe('account menu row alignment (issue 857)', () => {
  it.each(['button.user-menu__item', '.user-menu__logout'])(
    '%s clears the default side padding of a button',
    (selector) => {
      const decl = declaredFor(selector)
      expect(decl.get('padding-inline')).toBe('0')
    },
  )
})

describe('Save and Cancel in the display name form (issue 1225)', () => {
  // `app-chrome.scss` is the one sheet both surfaces load, so the look must be complete in it.
  it('draws both as compact buttons, with Save the main one', () => {
    const button = declaredFor('.user-menu__edit-btn')
    expect(button.get('min-height')).toBe('var(--app-btn-compact-min-height)')
    expect(button.get('font-size')).toBe('var(--app-btn-compact-font-size)')
    expect(button.get('color')).toBe('var(--app-accent)')
    const save = declaredFor('.user-menu__edit-btn--primary')
    expect(save.get('background')).toBe('var(--app-accent)')
    expect(save.get('color')).toBe('var(--app-on-accent)')
  })

  it('keeps both 44px by 44px on a phone', () => {
    const phone = declaredFor('.user-menu__edit-btn', { phone: true })
    expect(phone.get('min-height')).toBe('var(--app-btn-touch-min-height)')
    expect(phone.get('min-width')).toBe('var(--app-btn-touch-min-height)')
  })
})
