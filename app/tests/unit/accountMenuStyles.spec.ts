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

/** Every declaration set on `selector` by any rule in the compiled stylesheet. */
function declaredFor(selector: string) {
  const decl = new Map<string, string>()
  chrome.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return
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
