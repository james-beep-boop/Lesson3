// @vitest-environment jsdom
/**
 * The welcome tour's diagrams draw the real controls in their own classes (issue 644). Three stylesheet
 * facts keep that honest, checked against the source as `buttonSystem.spec.ts` does:
 *
 *  1. The tour's own rules never reach a real page control: every one is scoped under the tour.
 *  2. The "Word on a computer" note shows at exactly the width where the page's own rule hides Word.
 *  3. The drawing takes no pointer events, so the real hover rules (a filled `.btn`, an underlined menu
 *     item) never fire on it.
 *  4. The drawn action row is right-aligned as one group, so Edit sits beside PDF · Word · Share.
 *  5. Every real rule for a control the page draws once (nav, account menu, lesson bar, action row)
 *     also names the drawing's `tour-` twin class, so the drawing gets the same look without the real
 *     class (a page-wide lookup of which must find only the real control).
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import postcss from 'postcss'
import * as sass from 'sass'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const root = postcss.parse(
  readFileSync(resolve(here, '../../src/app/(frontend)/styles.css'), 'utf8'),
)

type Rule = { selectors: string[]; body: string; media: string | null }
const rulesOf = (sheet: postcss.Root) => {
  const out: Rule[] = []
  sheet.walkRules((rule) => {
    const parent = rule.parent
    out.push({
      selectors: rule.selectors.map((s) => s.trim()),
      body: rule.nodes.map((d) => d.toString()).join(';'),
      media: parent?.type === 'atrule' ? (parent as postcss.AtRule).params : null,
    })
  })
  return out
}
const rules = rulesOf(root)
/** The shared nav and account-menu stylesheet, compiled, so its `@extend`s show as selectors. */
const chromeRules = rulesOf(
  postcss.parse(sass.compile(resolve(here, '../../src/app/app-chrome.scss')).css),
)

/**
 * Every selector in `sheet` that starts at one of `classes` (no page ancestor before it, which the
 * drawing does not have) must sit in a rule that also holds it with each such class's `tour-` twin.
 */
function missingTwins(sheet: Rule[], classes: string[]) {
  const real = new RegExp(`\\.(${classes.join('|')})(?![\\w-])`, 'g')
  const missing: string[] = []
  let checked = 0
  for (const rule of sheet) {
    for (const sel of rule.selectors) {
      const first = real.exec(sel)
      real.lastIndex = 0
      if (!first || /[\s>+~]/.test(sel.slice(0, first.index))) continue
      checked += 1
      const twin = sel.replace(real, (_m, c: string) => `.tour-${c}`)
      if (!rule.selectors.includes(twin)) missing.push(`${sel} (wants ${twin})`)
    }
  }
  return { missing, checked }
}

/** The real controls the diagrams copy, as the page renders them (outside any tour). */
const PAGE = `
  <header class="app-header"><nav class="app-nav"><a class="app-nav__link">Lessons</a>
    <div class="user-menu"><button class="user-menu__avatar">AO
      <span class="user-menu__avatar-badge">2</span></button>
      <div class="user-menu__dropdown"><div class="user-menu__type">Teacher</div>
        <a class="user-menu__item">Messages<span class="user-menu__badge">2</span></a>
        <button class="user-menu__logout">Log out</button></div></div></nav></header>
  <div class="export-bar"><button class="btn">Edit</button>
    <span class="doc-buttons doc-buttons--toolbar"><button class="btn btn--primary">PDF</button>
      <button class="btn doc-buttons__word">Word</button></span>
    <span class="share-wrap"><button class="btn">Share ▾</button></span></div>
  <nav class="doc-nav"><a>Overview</a><span class="doc-nav__label">Lessons</span>
    <a class="doc-nav__lesson">1</a></nav>
  <details class="strand-section" open><summary class="strand-head">Strand 1</summary>
    <ul class="substrand-list"><li class="substrand-row"><div class="substrand-main">
      <a class="substrand-link"><span class="substrand-num">1.2</span>
        <span class="substrand-name">Chemicals of Life</span></a>
      <span class="substrand-count">9 lessons</span>
      <span class="substrand-actions"><button class="fav-toggle fav-toggle--label-mobile">
        <span class="fav-toggle__star">☆</span><span class="fav-toggle__label">Favourite</span></button>
      </span></div></li></ul></details>`

describe('tour diagram styles', () => {
  it('never reaches a real page control from a tour rule', () => {
    document.body.innerHTML = PAGE
    const controls = [...document.body.querySelectorAll('*')]
    expect(controls.length).toBeGreaterThan(30)
    const tourSelectors = rules
      .flatMap((r) => r.selectors)
      .filter((sel) => /\.tour-/.test(sel))
      // `::before` is not matchable; the element part is what decides the reach.
      .map((sel) => sel.replace(/::before$/, ''))
    expect(tourSelectors).toContain('.tour-diagram .strand-head')
    for (const sel of tourSelectors) {
      for (const el of controls) {
        expect(el.matches(sel), `${sel} reaches the page's .${el.className}`).toBe(false)
      }
    }
  })

  it('shows the Word note exactly where the page hides Word', () => {
    const hidesWord = rules.find(
      (r) =>
        r.selectors.includes('.doc-buttons .btn.doc-buttons__word') &&
        /display:\s*none/.test(r.body),
    )
    expect(hidesWord?.media).toBe('(max-width: 640px)')
    const note = rules.filter((r) => r.selectors.includes('.tour-word-note'))
    expect(note.map(({ media, body }) => [media, body])).toEqual([
      [null, 'display: none'],
      [hidesWord!.media, 'display: block'],
    ])
  })

  it('lays the action row out as the lesson page does: Edit at the left, PDF · Word · Share at the right', () => {
    // The page pushes the output group right with `margin-left: auto`; the drawing takes that rule as
    // it is, so a first button (Edit, Request editing access) stays at the left, as on the page.
    const pageGroup = rules.find((r) => r.selectors.includes('.doc-buttons--toolbar'))
    expect(pageGroup?.body).toMatch(/margin-left: auto/)
    const bar = rules.filter((r) => r.selectors.includes('.tour-diagram .tour-export-bar'))
    expect(bar.map((r) => r.body).join(';')).not.toMatch(/justify-content/)
    // Nothing in the drawing pulls the output group back to the left.
    const pulled = rules.filter(
      (r) =>
        r.selectors.some((s) => /tour-export-bar .*tour-doc-buttons--toolbar/.test(s)) &&
        /margin-left/.test(r.body),
    )
    expect(pulled).toEqual([])
  })

  it('draws the drawings at real size, and the dialog wider, on a computer only', () => {
    const wide = rules.filter((r) => r.media === '(min-width: 900px)')
    expect(wide.find((r) => r.selectors.includes('.modal--tour'))?.body).toBe('max-width: 44rem')
    expect(wide.find((r) => r.selectors.includes('.tour-diagram'))?.body).toBe('--tour-scale: 1')
    // The phone scale stays on the base rule.
    const base = rules.find((r) => r.selectors.includes('.tour-diagram') && r.media === null)
    expect(base?.body).toMatch(/--tour-scale: 0\.8/)
  })

  it('fades the neighbours to 0.65, legible but secondary', () => {
    const faded = rules.find((r) => r.selectors.includes('.tour-faded') && r.media === null)
    expect(faded?.body).toBe('opacity: 0.65')
  })

  it('gives the drawing every real rule of the controls the page draws once, by twin class', () => {
    const page = missingTwins(rules, [
      'doc-nav',
      'doc-nav__label',
      'doc-nav__lesson',
      'export-bar',
      'export-bar__plan-label',
      'lp-views',
      'doc-buttons--toolbar',
    ])
    expect(page.checked).toBeGreaterThanOrEqual(10)
    expect(page.missing).toEqual([])
    const chrome = missingTwins(chromeRules, [
      'app-nav',
      'app-nav__link',
      'user-menu',
      'user-menu__avatar',
      'user-menu__avatar-badge',
      'user-menu__dropdown',
      'user-menu__type',
      'user-menu__item',
      'user-menu__badge',
      'user-menu__logout',
    ])
    expect(chrome.checked).toBeGreaterThanOrEqual(15)
    expect(chrome.missing).toEqual([])
  })

  it('takes no pointer events on the drawing, so the real hover rules never fire', () => {
    const diagram = rules.find((r) => r.selectors.includes('.tour-diagram') && r.media === null)
    expect(diagram?.body).toMatch(/pointer-events: none/)
  })
})
