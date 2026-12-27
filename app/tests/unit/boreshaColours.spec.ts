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

const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
  (path) => /\.(s?css|tsx?)$/.test(path) && !/^(generator|decks)\/vendor\//.test(path),
)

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
    ['on-accent', 'green'],
    ['on-accent', 'green-hover'],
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

  // A pale blue made from the accent: the hovered or keyboard-focused links of the content preview and
  // the lesson page, the open slide, the current upload step, the tour's highlight, and so on.
  it.each([
    'endpoints/previewShared.ts',
    'app/(frontend)/styles.css',
    'app/(payload)/custom.scss',
    'app/app-ares-upload.scss',
  ])('blue and grey text on every blue tint in %s', (path) => {
    const tints = [
      ...read(path).matchAll(
        /background: color-mix\(in srgb, (?:var\(--(?:app-)?accent\)|\$\{accent\}) (\d+)%/g,
      ),
    ].map(([, percent]) => Number(percent))
    expect(tints.length).toBeGreaterThan(0)
    for (const percent of tints) {
      for (const under of ['surface', 'surface-soft']) {
        const tint = mix(token(under), token('accent'), percent / 100)
        for (const text of ['accent', 'text-muted']) {
          expect(
            contrast(token(text), tint),
            `${text} on ${percent}% over ${under}`,
          ).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })
})

describe('the header', () => {
  it.each([
    ['app/(frontend)/layout.tsx', 'app-header suite-header', 'Wordmark'],
    ['components/SiteShellBoundary.tsx', 'app-header suite-header', 'Wordmark'],
    ['components/AdminHeaderMenu/index.tsx', 'lp-admin-header suite-header', 'Wordmark'],
    ['components/AuthPageFrame.tsx', 'app-header suite-header login-brandbar', 'BrandIcon'],
    ['app/(password-change)/layout.tsx', 'app-header suite-header login-brandbar', 'BrandIcon'],
    [
      'app/(school-recovery)/copied-server/page.tsx',
      'app-header suite-header login-brandbar',
      'BrandIcon',
    ],
  ])('%s takes the shared look and the icon', (path, classes, icon) => {
    const header = read(path).split(`<header className="${classes}">`)[1]?.split('</header>')[0]
    expect(header).toContain(`<${icon} />`)
  })

  it('has the icon on a white tile: 44px, and on the sign-in pages 60px or 36px (issue 1305)', () => {
    const tile = (property: string) => declared(chrome, '.brand__icon', property)
    expect([tile('width'), tile('height'), tile('padding')]).toEqual(['44px', '44px', '2px'])
    expect(tile('box-sizing')).toBe('border-box')
    expect(tile('border-radius')).toBe('var(--app-radius)')
    expect(tile('background')).toBe('var(--app-surface)')
    const sizes: string[][] = []
    frontend.walkRules(/\.brand__icon$/, (rule) => {
      const media = rule.parent?.type === 'atrule' ? (rule.parent as postcss.AtRule).params : ''
      rule.walkDecls(/^(width|height)$/, (decl) => {
        sizes.push([media, rule.selector, decl.prop, decl.value])
      })
    })
    const phone = '(max-width: 760px)'
    expect(sizes).toEqual([
      ['', '.login-brandbar__name .brand__icon', 'width', '60px'],
      ['', '.login-brandbar__name .brand__icon', 'height', '60px'],
      [phone, '.login-brandbar .brand__icon', 'width', '36px'],
      [phone, '.login-brandbar .brand__icon', 'height', '36px'],
    ])
  })

  it('has the gradient and the green line, from one rule on both surfaces', () => {
    expect(declared(chrome, '.suite-header', 'background')).toBe('var(--app-header-bg)')
    expect(declared(chrome, '.suite-header', 'border-bottom')).toBe('4px solid var(--app-green)')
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
    // The green line is part of the gap under a caption, not an extra 4px (tour e2e test W7).
    expect(declared(frontend, '.tour-diagram > .tour-band:last-child', 'padding-bottom')).toBe(
      'calc(0.6rem - 4px)',
    )
    // No width hides the icon or the names in the drawing (issue 1305).
    frontend.walkDecls(/^(display|visibility)$/, (decl) => {
      if (/tour-brand|brand__/.test((decl.parent as postcss.Rule).selector))
        expect(decl.value).not.toMatch(/none|hidden/)
    })
    const band = '.tour-diagram .tour-band'
    expect(declared(frontend, `${band} .tour-ctl--hi`, 'outline-color')).toBe(WHITE)
    expect(declared(frontend, `${band} .welcome-nav-arrow`, 'color')).toBe(WHITE)
  })
})

describe('the two app buttons', () => {
  // The resting colours are checked on the rendered buttons in `authDestinations.spec.tsx`.
  it.each([
    ['.btn.btn--primary', 'var(--app-btn-primary-hover-bg)'],
    ['.btn.btn--content', 'var(--app-green-hover)'],
  ])('%s deepens in its own colour on hover and keyboard focus', (selector, colour) => {
    for (const state of [':hover', ':focus-visible']) {
      expect(declared(frontend, selector + state, 'background')).toBe(colour)
      expect(declared(frontend, selector + state, 'border-color')).toBe(colour)
    }
  })
})

describe('page titles', () => {
  it('are navy on the App pages, in both editors and on Payload pages', () => {
    expect(declared(frontend, '.page-heading h1', 'color')).toBe(NAVY)
    expect(declared(admin, '.lesson-controls__title', 'color')).toBe(NAVY)
    expect(declared(admin, '.lesson-controls__title strong', 'color')).toBeUndefined()
    expect(declared(admin, '.doc-header__title', 'color')).toBe(NAVY)
    expect(declared(admin, '.list-header__title', 'color')).toBe(NAVY)
  })

  it('have one gold line, 4px high and 3rem wide, from the shared stylesheet', () => {
    for (const title of ['.title-accent', '.doc-header__title', '.list-header__title']) {
      const line = (property: string) => declared(admin, `${title}::after`, property)
      expect(line('background'), title).toBe('var(--app-gold)')
      expect(line('height'), title).toBe('4px')
      expect(line('width'), title).toBe('3rem')
    }
    expect(declared(chrome, '.title-accent::after', 'background')).toBe('var(--app-gold)')
    expect(read('components/PageHeader.tsx')).toContain('<h1 className="title-accent"')
    // Every other page's own title: `.login-title` draws the same line, centred.
    expect(declared(frontend, '.login-title::after', 'background')).toBe('var(--app-gold)')
    const titles = files
      .filter((path) => path.endsWith('.tsx'))
      .flatMap((path) => read(path).match(/<h1\b[^>]*>/g) ?? [])
      // The school's name on the sign-in page is a label above the headline, in teal.
      .filter((title) => !title.includes('school-name'))
    expect(titles.length).toBeGreaterThan(5)
    expect(titles.filter((title) => !/title-accent|login-title/.test(title))).toEqual([])
    // The lesson plan and presentation editors share this control bar.
    expect(read('components/LessonControls/index.tsx')).toMatch(
      /<div className="title-accent">\s*<span className="lesson-controls__title">/,
    )
  })

  it('limits the shared version heading to two lines', () => {
    expect(declared(admin, '.lesson-controls__title', '-webkit-line-clamp')).toBe('2')
    expect(declared(admin, '.lesson-controls__title', 'white-space')).toBeUndefined()
  })

  it('uses the compact heading size in the shared version toolbar', () => {
    expect(declared(admin, '.lesson-controls__title', 'font-size')).toBe(
      'var(--app-section-title-size)',
    )
  })
})

describe('one source for each colour', () => {
  it('no other source file repeats a Boresha Learning colour', () => {
    expect(files.length).toBeGreaterThan(100)
    const colours = [
      ...['accent', 'btn-primary-hover-bg', 'green', 'green-hover'],
      ...['navy', 'teal', 'gold', 'header-bg', 'intro-text', 'switch-bg'],
    ].flatMap((name) => token(name).match(/#[\da-f]{6}/gi)!)
    expect(colours).toHaveLength(12)
    const repeated = new RegExp(colours.join('|'), 'i')
    expect(
      files.filter((path) => path !== 'app/app-tokens.scss' && repeated.test(read(path))),
    ).toEqual([])
  })

  it('the old blue is gone from the source', () => {
    expect(files.filter((path) => /#1f5fa8|#17497f|31, ?95, ?168/i.test(read(path)))).toEqual([])
  })
})
