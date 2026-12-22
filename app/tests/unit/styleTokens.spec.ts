/**
 * One set of text sizes, corners and colours (issue 1117). Every stylesheet under `src` takes them from
 * `app-tokens.scss`; a number or hex typed anywhere else is how about 40 sizes crept in.
 *
 * Read as source, not compiled: a deliberate exception is a comment, and Sass drops `//` comments.
 * To make one, write `style-scale-exception: <reason>` in a comment on the line above.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../../src')
const tokens = readFileSync(join(src, 'app/app-tokens.scss'), 'utf8')

const sheets = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((path) => /\.s?css$/.test(path))
  .filter((path) => !/app-tokens\.scss$|^(generator|decks)\/vendor\//.test(path))

/** Comments become spaces, so line numbers still match. */
const withoutComments = (css: string) =>
  css.replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*/g, (comment) => comment.replace(/[^\n]/g, ' '))

/** A token on its own; one with a fallback (`var(--x, 1.05rem)`) keeps its fallback and is checked. */
const withoutTokens = (value: string) => value.replace(/var\(--[\w-]+\)/g, '')

const CORNER = /^(var\(--(app-radius|app-btn-radius|radius)\)|999px|50%|0)$/

function problem(property: string, value: string): string | null {
  if (/#[\da-f]{3,8}\b/i.test(value)) return 'raw colour'
  if (property === 'font-size' && /\d|small|medium|large/.test(withoutTokens(value)))
    return 'raw text size'
  if (property === 'font' && /\d/.test(withoutTokens(value))) return 'raw text size'
  if (/^border-([a-z]+-)*radius$/.test(property)) {
    const corners = value.replace('!important', '').trim().split(/\s+/)
    if (!corners.every((corner) => CORNER.test(corner))) return 'raw corner'
  }
  return null
}

function problemsIn(css: string): string[] {
  const lines = css.split('\n')
  const code = withoutComments(css)
  return [...code.matchAll(/([\w-]+)\s*:\s*([^;{}]+);/g)].flatMap((match) => {
    const [, property, value] = match
    const found = problem(property, value)
    const line = code.slice(0, match.index).split('\n').length
    if (!found || lines[line - 2]?.includes('style-scale-exception: ')) return []
    return [`${line}: ${found}: ${property}: ${value}`]
  })
}

describe('stylesheets use the shared sizes, corners and colours', () => {
  it('finds the stylesheets', () => {
    expect(sheets).toContain('app/(frontend)/styles.css')
    expect(sheets).toContain('app/(payload)/custom.scss')
    expect(sheets.some((path) => path.endsWith('.module.css'))).toBe(true)
  })

  it.each(sheets)('%s', (path) => {
    expect(problemsIn(readFileSync(join(src, path), 'utf8')), relative(src, path)).toEqual([])
  })

  it.each([
    'font-size: 0.9rem;',
    'font-size: 13px;',
    'font-size: 0.85em;',
    'font-size: smaller;',
    'font-size: clamp(1rem, 4vw, 2rem);',
    'font-size: var(--app-missing-size, 1.05rem);',
    'font: 600 13px/1.2 sans-serif;',
    'color: #1e6b34;',
    'border: 1px solid #ccc;',
    'color: var(--app-danger, #b00020);',
    'border-radius: 4px;',
    'border-radius: 0.5rem;',
    'border-top-left-radius: 8px;',
    'border-radius: var(--app-radius) 3px 0 0;',
  ])('refuses %s', (declaration) => {
    expect(problemsIn(`.a {\n  ${declaration}\n}`)).toHaveLength(1)
  })

  it.each([
    'font-size: var(--app-label-size);',
    'font-size: calc(var(--app-label-size) / var(--tour-scale));',
    'font-size: inherit;',
    'font: inherit;',
    'border-radius: 999px;',
    'border-radius: 50%;',
    'border-radius: var(--app-radius) var(--app-radius) 0 0;',
    'border-radius: 0 !important;',
    '/* style-scale-exception: a printed page. */\n  font: 11pt/1.35 sans-serif;',
    '// #888 was 13px before\n  color: var(--app-text);',
  ])('allows %s', (declaration) => {
    expect(problemsIn(`#field-add:hover {\n  ${declaration}\n}`)).toEqual([])
  })
})

describe('the state colours', () => {
  const hex = (name: string) => {
    const value = new RegExp(`${name}:\\s*(#[\\da-f]{3,6});`).exec(tokens)?.[1]
    expect(value, `${name} is a hex in app-tokens.scss`).toBeDefined()
    return value!.length === 4 ? value!.replace(/[\da-f]/g, '$&$&') : value!
  }
  const luminance = (colour: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((at) => parseInt(colour.slice(at, at + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a: string, b: string) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (light + 0.05) / (dark + 0.05)
  }

  it.each(['success', 'warning', 'danger'])('%s is readable as text (WCAG AA)', (state) => {
    const own = `--app-${state}-bg`
    for (const background of [own, '--app-surface', '--app-surface-soft']) {
      expect(contrast(hex(`--app-${state}`), hex(background)), background).toBeGreaterThanOrEqual(
        4.5,
      )
    }
    expect(contrast(hex('--app-text'), hex(own)), 'text on the notice').toBeGreaterThanOrEqual(4.5)
  })
})
