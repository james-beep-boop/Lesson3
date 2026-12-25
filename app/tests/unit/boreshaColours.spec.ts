/**
 * The Boresha Learning colours (issue 1244). Mark may still adjust them, so the contrast is computed
 * from the values in `app-tokens.scss`: a new colour that is too pale to read fails here.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import postcss from 'postcss'
import * as sass from 'sass'
import { describe, expect, it } from 'vitest'

import { contrast, mix } from '../helpers/contrast.js'

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../../src')
const read = (path: string) => readFileSync(join(src, path), 'utf8')
const compiled = (path: string) => postcss.parse(sass.compile(join(src, path)).css)
const tokens = read('app/app-tokens.scss')
const chrome = compiled('app/app-chrome.scss')
const admin = compiled('app/(payload)/custom.scss')
const frontend = postcss.parse(read('app/(frontend)/styles.css'))

function token(name: string): string {
  const value = new RegExp(`--app-${name}:\\s*([^;]+);`).exec(tokens)?.[1]
  expect(value, `--app-${name} is in app-tokens.scss`).toBeDefined()
  return value!.replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3')
}

/** Every 1% of the header's gradient, from left to right. */
function headerColours(): string[] {
  const stops = [...token('header-bg').matchAll(/(#[\da-f]{6}) (\d+)%/g)].map(
    ([, colour, at]) => [colour, Number(at)] as const,
  )
  expect(stops[0][1]).toBe(0)
  expect(stops.at(-1)![1]).toBe(100)
  return Array.from({ length: 101 }, (_, at) => {
    const next = Math.max(
      1,
      stops.findIndex(([, stop]) => stop >= at),
    )
    const [[from, start], [to, end]] = [stops[next - 1], stops[next]]
    return mix(from, to, (at - start) / (end - start))
  })
}

/** What `sheet` declares for `property` on exactly `selector`, outside media queries. */
function declared(sheet: postcss.Root, selector: string, property: string): string | undefined {
  let value: string | undefined
  sheet.walkRules((rule) => {
    if (rule.parent?.type !== 'root' || !rule.selectors.includes(selector)) return
    rule.walkDecls(property, (decl) => {
      value = decl.value
    })
  })
  return value
}

const WHITE = 'var(--app-on-accent)'
const NAVY = 'var(--app-navy)'

describe('contrast (WCAG AA, 4.5:1)', () => {
  it('white text is readable on every part of the header', () => {
    for (const colour of headerColours()) {
      expect(contrast(token('on-accent'), colour), colour).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('the faded items in the welcome tour drawing of the header are readable', () => {
    const opacity = Number(declared(frontend, '.tour-diagram .tour-band .tour-faded', 'opacity'))
    for (const colour of headerColours()) {
      const faded = mix(colour, token('on-accent'), opacity)
      expect(contrast(faded, colour), colour).toBeGreaterThanOrEqual(4.5)
    }
  })

  it.each([
    ['on-accent', 'accent'],
    ['on-accent', 'btn-primary-hover-bg'],
    ['on-accent', 'content-manager'],
    ['on-accent', 'content-manager-hover'],
    ['accent', 'surface'],
    ['accent', 'surface-soft'],
    ['navy', 'surface'],
    ['teal', 'surface'],
    ['teal', 'surface-soft'], // in the account menu
    ['intro-text', 'surface'],
    ['text-muted', 'switch-bg'],
    ['text', 'switch-bg'],
  ])('%s on %s', (text, background) => {
    expect(contrast(token(text), token(background))).toBeGreaterThanOrEqual(4.5)
  })
})

describe('the header', () => {
  it.each([
    ['app/(frontend)/layout.tsx', 'app-header suite-header'],
    ['components/SiteShellBoundary.tsx', 'app-header suite-header'],
    ['components/AdminHeaderMenu/index.tsx', 'lp-admin-header suite-header'],
    ['components/AuthPageFrame.tsx', 'app-header suite-header login-brandbar'],
    ['app/(password-change)/layout.tsx', 'app-header suite-header login-brandbar'],
    ['app/(school-recovery)/copied-server/page.tsx', 'app-header suite-header login-brandbar'],
  ])('%s takes the shared look', (path, classes) => {
    expect(read(path)).toContain(`<header className="${classes}">`)
  })

  it('has the gradient and the green line, from one rule on both surfaces', () => {
    expect(declared(chrome, '.suite-header', 'background')).toBe('var(--app-header-bg)')
    expect(declared(chrome, '.suite-header', 'border-bottom')).toBe(
      '4px solid var(--app-content-manager)',
    )
    for (const [sheet, selector] of [
      [frontend, '.app-header'],
      [admin, '.lp-admin-header'],
    ] as const) {
      expect(declared(sheet, selector, 'padding')).toBeDefined()
      expect(declared(sheet, selector, 'background')).toBeUndefined()
      expect(declared(sheet, selector, 'border-bottom')).toBeUndefined()
    }
    // The sign-in pages have no line.
    expect(declared(frontend, '.login-brandbar', 'border-bottom')).toBe('0')
  })

  it("never paints Payload's own .app-header", () => {
    chrome.walkRules((rule) => {
      expect(rule.selector).not.toMatch(/\.app-header/)
    })
  })

  it('shows the dot, the badges, the avatar and the focus outline in white, not the accent blue', () => {
    const inHeader = (selector: string, property: string) =>
      declared(chrome, `.suite-header ${selector}`, property)
    expect(inHeader('.app-nav__link', 'color')).toBe(WHITE)
    expect(inHeader('.app-nav__dot', 'background')).toBe(WHITE)
    for (const onWhite of ['.app-nav__badge', '.user-menu__avatar-badge', '.user-menu__avatar']) {
      expect(inHeader(onWhite, 'background'), onWhite).toBe(WHITE)
      expect(inHeader(onWhite, 'color'), onWhite).toBe(NAVY)
    }
    for (const control of ['.brand', '.app-nav__link', '.user-menu__avatar']) {
      expect(inHeader(`${control}:focus-visible`, 'outline'), control).toBe(
        `var(--app-btn-focus-ring) solid ${WHITE}`,
      )
    }
    expect(declared(frontend, '.login-brandbar__logos a:focus-visible', 'outline')).toBe(
      `var(--app-btn-focus-ring) solid ${WHITE}`,
    )
  })

  it('leaves the open account menu and the discussion list as they were', () => {
    expect(declared(chrome, '.user-menu__dropdown', 'background')).toBe('var(--app-surface-soft)')
    expect(declared(chrome, '.user-menu__badge', 'background')).toBe('var(--app-accent)')
    expect(declared(chrome, '.disc-dot', 'background')).toBe('var(--app-accent)')
    chrome.walkRules((rule) => {
      if (!rule.selector.includes('.suite-header ')) return
      expect(rule.selector).not.toMatch(/user-menu__(?!avatar)|disc-dot/)
    })
  })

  it("gives the welcome tour's drawing the same rules", () => {
    expect(declared(chrome, '.tour-band', 'background')).toBe('var(--app-header-bg)')
    expect(declared(chrome, '.tour-band .tour-app-nav__link', 'color')).toBe(WHITE)
    expect(declared(chrome, '.tour-band .tour-user-menu__avatar', 'color')).toBe(NAVY)
    expect(declared(chrome, '.tour-band .tour-user-menu__avatar-badge', 'color')).toBe(NAVY)
    const band = '.tour-diagram .tour-band'
    expect(declared(frontend, `${band} .tour-ctl--hi`, 'outline-color')).toBe(WHITE)
    expect(declared(frontend, `${band} .welcome-nav-arrow`, 'color')).toBe(WHITE)
  })
})

describe('pages that cannot load the stylesheets repeat the token values', () => {
  it('the "not ready yet" page', () => {
    const page = read('app/siteUnavailable.ts')
    expect(page).toContain(`background: ${token('header-bg')};`)
    expect(page).toContain(`border-bottom: 4px solid ${token('content-manager')};`)
    expect(page).toMatch(new RegExp(`h1 \\{[^}]*color: ${token('navy')};`))
  })

  it('the content preview', () => {
    const page = read('endpoints/previewShared.ts')
    const accent = token('accent')
    expect(page).toContain(`border-left: 4px solid ${accent};`)
    expect(page).toContain(`color: ${accent};`)
    const rgb = [1, 3, 5].map((at) => parseInt(accent.slice(at, at + 2), 16)).join(', ')
    expect(page).toContain(`background: rgba(${rgb}, 0.1);`)
  })

  it('the old blue is gone from the source', () => {
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
      (path) => /\.(s?css|tsx?)$/.test(path) && !/^(generator|decks)\/vendor\//.test(path),
    )
    expect(files.length).toBeGreaterThan(100)
    expect(files.filter((path) => /#1f5fa8|#17497f|31, ?95, ?168/i.test(read(path)))).toEqual([])
  })
})
