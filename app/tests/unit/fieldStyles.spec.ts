/**
 * One look for text fields and dropdowns (issue 1225): `app-fields.scss`, loaded by the App pages and by
 * the admin screens; and the small tags' fills. Reads the compiled stylesheets; the sizes on screen are measured in
 * `tests/e2e/spacing.e2e.spec.ts`.
 */
import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import postcss, { type Rule } from 'postcss'
import * as sass from 'sass'
import { describe, expect, it } from 'vitest'

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../../src')
const compile = (path: string) =>
  postcss.parse(sass.compile(join(src, path), { logger: sass.Logger.silent }).css)

const rulesOf = (path: string) => {
  const rules: Rule[] = []
  compile(path).walkRules((rule) => void rules.push(rule))
  return rules
}
const declarations = (rules: Rule[]) =>
  rules.flatMap((rule) =>
    rule.nodes.flatMap((node) => (node.type === 'decl' ? [[node.prop, node.value]] : [])),
  )

describe.each(['app/app-frontend.scss', 'app/(payload)/custom.scss'])(
  'the shared field rule in %s',
  (path) => {
    const shared = rulesOf(path).filter((rule) => rule.selector.startsWith(':where(.app-main'))

    it('takes its size, text, border and corner from the tokens', () => {
      expect(Object.fromEntries(declarations(shared))).toMatchObject({
        'min-height': 'var(--app-field-min-height)',
        padding: 'var(--app-field-padding-block) var(--app-field-padding-inline)',
        border: '1px solid var(--app-border)',
        'border-radius': 'var(--app-radius)',
        'font-size': 'var(--app-body-size)',
      })
    })

    it('never fixes a height, so a field grows with enlarged text', () => {
      expect(shared.length).toBeGreaterThan(0)
      expect(declarations(shared).map(([prop]) => prop)).not.toContain('height')
      expect(declarations(shared).map(([prop]) => prop)).not.toContain('max-height')
    })

    it('leaves out the fields in Payload’s own editor', () => {
      for (const rule of shared)
        expect(rule.selector).toMatch(
          /^:where\(\.app-main, \.login-form, \.modal__field, \.user-menu__edit, \.lesson-controls__group\) /,
        )
    })
  },
)

it('makes a field 44px tall on a phone', () => {
  const height: Record<string, string> = {}
  compile('app/app-tokens.scss').walkDecls('--app-field-min-height', (decl) => {
    const parent = decl.parent?.parent
    height[parent?.type === 'atrule' ? (parent as postcss.AtRule).params : 'all'] = decl.value
  })
  expect(height).toEqual({
    all: 'var(--app-btn-min-height)',
    '(max-width: 640px)': 'var(--app-btn-touch-min-height)',
  })
})

/** Each needs its reason in a comment beside the rule. The first three are not text fields. */
const ALLOWED = [
  '.checkRow input: height',
  '.filter-grade input: height',
  '.teaching-grid__check input: height',
  '.lp-search input: padding-right',
  '.pw-field .pw-field__input: padding-right',
  '.personRow :is(.personInput, :global(.pw-field__input)): min-height',
]
/** The admin stylesheet also styles Payload's fields and the two editors', which are left alone. */
const sheets = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((path) => /\.s?css$/.test(path))
  .filter((path) => !/custom\.scss$|app-(tokens|fields|frontend)\.scss$|vendor\//.test(path))

/** Each `selector: property` in those sheets that sizes a control the test picks out. */
const sizing = (picks: (selector: string) => boolean) => {
  const SIZE = /^((min-|max-)?height|padding.*|font.*|border(?!-color).*|line-height|appearance)$/
  const found = sheets.flatMap((path) =>
    rulesOf(path).flatMap((rule) =>
      rule.selectors
        .filter((selector) => !selector.includes('::') && picks(selector))
        .flatMap((selector) =>
          declarations([rule])
            .filter(([prop]) => SIZE.test(prop))
            .map(([prop]) => `${selector}: ${prop}`),
        ),
    ),
  )
  return [...new Set(found)].sort()
}

it('has no other rule that sizes a field', () => {
  const FIELD =
    /(?:^|[\s>+~(,])(?:input|select|textarea)(?![\w-])[^\s]*$|(?:__select|__search|__input|edit-input|personInput|\.field|msg-reply__body)(?![\w-])[^\s]*$/
  const isField = (selector: string) => FIELD.test(selector) && !selector.includes('[type=file]')
  expect(sizing(isField)).toEqual([...ALLOWED].sort())
})

it('leaves the size of a page’s buttons to the button system', () => {
  // A bare `button` in a page's own sheet outranks `.btn`, so its Cancel stops matching the others.
  // These three are not Cancel or Save: Getting started, the copied-server choices, the Usage switch.
  const sized = sizing((selector) => /[\s>+~(,]button(?![\w.-])/.test(selector))
  expect([...new Set(sized.map((found) => found.split(': ')[0]))]).toEqual([
    '.actions button',
    '.option button',
    '.switch button',
  ])
})

it('keeps the document search beside its dropdowns while they fit', () => {
  const search = rulesOf('app/app-manage.scss').filter(({ selector }) =>
    /\.lp-document-cleanup__filters .*__search$/.test(selector),
  )
  // 100% gives it a line of its own at every width; the shared `flex: 1` alone squeezes it to nothing.
  expect(declarations(search)).toEqual([['flex-basis', '10.5rem']])
})

it('gives each kind of small tag the colour it had before they shared a class', () => {
  const tags = rulesOf('app/(frontend)/styles.css').filter(({ selector }) =>
    /^\.tag(--\w+)?$/.test(selector),
  )
  const fills = tags.map((rule) => [
    rule.selector,
    Object.fromEntries(declarations([rule])).background,
  ])
  expect(Object.fromEntries(fills)).toEqual({
    '.tag': undefined,
    '.tag--soft': 'var(--bg-soft)',
    '.tag--handled': 'var(--app-success-bg)',
  })
})
