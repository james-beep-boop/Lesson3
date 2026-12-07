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
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import postcss from 'postcss'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const root = postcss.parse(
  readFileSync(resolve(here, '../../src/app/(frontend)/styles.css'), 'utf8'),
)

const rules: { selectors: string[]; body: string; media: string | null }[] = []
root.walkRules((rule) => {
  const parent = rule.parent
  rules.push({
    selectors: rule.selectors.map((s) => s.trim()),
    body: rule.nodes.map((d) => d.toString()).join(';'),
    media: parent?.type === 'atrule' ? (parent as postcss.AtRule).params : null,
  })
})

/** The real controls the diagrams copy, as the page renders them (outside any tour). */
const PAGE = `
  <header class="app-header"><nav class="app-nav"><a class="app-nav__link">Lessons</a>
    <div class="user-menu"><button class="user-menu__avatar">AO
      <span class="user-menu__avatar-badge">2</span></button>
      <div class="user-menu__dropdown"><div class="user-menu__type">Teacher</div>
        <a class="user-menu__item">Messages<span class="user-menu__badge">2</span></a>
        <button class="user-menu__logout">Log Out</button></div></div></nav></header>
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
        <span class="fav-toggle__star">☆</span><span class="fav-toggle__label">Favorite</span></button>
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

  it('right-aligns the whole action row, a first button (Edit) included', () => {
    // The page pushes PDF · Word · Share right with `margin-left: auto` on the output group, which
    // would leave Edit alone at the far left of the drawing (review R1).
    const pageGroup = rules.find((r) => r.selectors.includes('.doc-buttons--toolbar'))
    expect(pageGroup?.body).toMatch(/margin-left: auto/)
    const bar = rules.filter((r) => r.selectors.includes('.tour-diagram .export-bar'))
    expect(bar.map((r) => r.body).join(';')).toMatch(/justify-content: flex-end/)
    const group = rules.find((r) =>
      r.selectors.includes('.tour-diagram .export-bar .doc-buttons--toolbar'),
    )
    expect(group?.media).toBeNull()
    expect(group?.body).toBe('margin-left: 0')
    // No tour caption rule widens the first button's column away from PDF.
    expect(rules.flatMap((r) => r.selectors).some((s) => /export-bar.*:first-child/.test(s))).toBe(
      false,
    )
  })

  it('takes no pointer events on the drawing, so the real hover rules never fire', () => {
    const diagram = rules.find((r) => r.selectors.includes('.tour-diagram') && r.media === null)
    expect(diagram?.body).toMatch(/pointer-events: none/)
  })
})
