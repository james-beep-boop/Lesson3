/**
 * Comparing two versions of a presentation (issue 1302, `decks/compareVersions.ts`): which text each
 * slide's row holds, how slides pair, and that a pair is cached apart from the lesson plans'. The
 * diff itself is the lesson plan page's (`compareDiffGroups.spec.ts`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getArtifact, putArtifact } = vi.hoisted(() => ({
  getArtifact: vi.fn(),
  putArtifact: vi.fn(),
}))
vi.mock('../../src/generator/artifactCache', async () => {
  const actual = await vi.importActual<typeof import('../../src/generator/artifactCache')>(
    '../../src/generator/artifactCache',
  )
  return { ...actual, getArtifact, putArtifact }
})

import {
  DECK_COMPARE_FORMAT_VERSION,
  deckVersionAreas,
  diffDeckVersionsCached,
} from '../../src/decks/compareVersions'
import { storeDeckSpec } from '../../src/decks/storage'
import type { CompareGroup } from '../../src/generator/htmlDiffCache'
import { window } from '../../src/lib/domWindow'
import type { DeckVersion } from '../../src/payload-types'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2 } from '../helpers/pilotV2Fixture'

type Spec = NonNullable<DeckVersion['spec']>
type Slide = NonNullable<Spec['slides']>[number]

const stored = (edit?: (spec: Spec) => void, source: Record<string, unknown> = pilotDeckSpec()) => {
  const spec = structuredClone(storeDeckSpec(source)) as Spec
  edit?.(spec)
  return spec
}
/** A small slide holding only what a case sets. */
const slide = (fields: Record<string, unknown>) => ({ title: 'Cells', ...fields }) as Slide
const areas = (spec: Spec) => deckVersionAreas(spec)[0]!.areas
const slideHtml = (fields: Record<string, unknown>) =>
  areas({ slides: [slide(fields)] } as Spec)[1]!.html

describe("a slide's text", () => {
  it('has the title, the words and then the notes, under the names the editor shows', () => {
    const html = slideHtml({
      subtitle: 'Look closely.',
      blocks: [{ type: 'text', text: 'What do you see?' }],
      notes: { say: [{ value: 'Welcome.' }], look_for: [{ value: 'Two ideas.' }] },
    })
    expect(html).toBe(
      '<div data-compare-tab=""><h5>Words on the slide</h5>' +
        '<div data-compare-field="spec.slides.0.title"><h6>Title</h6><p>Cells</p></div>' +
        '<div data-compare-field="spec.slides.0.subtitle"><h6>Subtitle</h6><p>Look closely.</p></div>' +
        '<div data-compare-field="spec.slides.0.blocks.0.text"><h6>Block 1 · Text</h6><p>What do you see?</p></div>' +
        '</div><div data-compare-tab=""><h5>Teacher notes</h5>' +
        '<div data-compare-field="spec.slides.0.notes.say"><h6>Say</h6><p>Welcome.</p></div>' +
        '<div data-compare-field="spec.slides.0.notes.look_for"><h6>Look for</h6><p>Two ideas.</p></div></div>',
    )
  })

  it.each([
    ['a title', { title: '<img src=x onerror=alert(1)> & co' }],
    [
      'a list item',
      { blocks: [{ type: 'bullets', items: [{ value: '<script>' }, { value: 'b' }] }] },
    ],
    ['a bullet in a text', { blocks: [{ type: 'text', text: '- <script>' }] }],
    [
      'a table cell',
      { blocks: [{ type: 'table', rows: [{ cells: [{ value: '<script>' }, { value: 'b' }] }] }] },
    ],
    ['a note', { notes: { say: [{ value: '<script>' }] } }],
    [
      "a notes row's own label",
      { notes: { ordered: [{ label: '<script>', items: [{ value: 'x' }] }] } },
    ],
  ])('escapes %s', (_what, fields) => {
    const html = slideHtml(fields)
    expect(html).not.toMatch(/<(script|img)/)
    expect(html).toMatch(/&lt;(script|img)/)
  })

  it('draws paragraphs, bullets, lists and tables as such', () => {
    expect(slideHtml({ blocks: [{ type: 'text', text: 'One.\nTwo.\n- a\n- b' }] })).toContain(
      '<p>One.</p><p>Two.</p><ul><li>a</li><li>b</li></ul>',
    )
    expect(
      slideHtml({ notes: { do: [{ value: 'Set up.\n- Lenses' }, { value: 'Second' }] } }),
    ).toContain(
      '<h6>Do</h6><ul><li><p>Set up.</p><ul><li>Lenses</li></ul></li><li><p>Second</p></li></ul>',
    )
    expect(
      slideHtml({
        blocks: [
          {
            type: 'table',
            rows: [
              { cells: [{ value: 'Part' }, { value: 'Job' }] },
              { cells: [{ value: 'Wall\n- thick' }, { value: '' }] },
            ],
          },
        ],
      }),
    ).toContain(
      '<h6>Block 1 · Table</h6><table><tbody><tr><td><p>Part</p></td><td><p>Job</p></td></tr>' +
        '<tr><td><p>Wall</p><ul><li>thick</li></ul></td><td><p>—</p></td></tr></tbody></table>',
    )
  })

  it('leaves out Details, picture ids, icon names and empty fields', () => {
    const html = slideHtml({
      phase: 'observe',
      time_note: '',
      blocks: [
        { type: 'illustration', text: 'A drawing.', art_id: 'nairobi_garden', style: 'normal' },
        { type: 'bullets', items: [{ value: 'people :: Turn to your partner.' }] },
      ],
      resources: [{ value: 'predict.video' }],
      check_for_understanding: true,
      cfu: { part: 1, question: 'Which part?', options: [{ value: 'Nucleus' }], answer: 'A' },
    })
    expect(html).toContain('Turn to your partner.')
    expect(html).toContain('A drawing.')
    for (const left of ['Observe', 'nairobi', 'people', 'video', 'Which part?', 'Nucleus', 'Time'])
      expect(html, left).not.toContain(left)
  })

  it('holds the answer keys and minutes that administrators change', () => {
    expect(slideHtml({ minutes: 4, notes: { answer_key: [{ value: 'The nucleus.' }] } })).toMatch(
      /<h6>Minutes<\/h6><p>4<\/p>.*<h6>Answer key<\/h6><p>The nucleus\.<\/p>/,
    )
  })

  it('leaves out a list with nothing in it', () => {
    expect(slideHtml({ notes: { do: [{ value: '' }, { value: ' ' }] } })).not.toContain('Do')
  })

  it("heads a check slide's notes by their rows' labels", () => {
    const check = areas(stored(undefined, pilotV2[9].spec)).find(({ html }) =>
      html.includes('BIG IDEA BEING CHECKED'),
    )!
    expect(check.label).toMatch(/^Slide 7 · Check for understanding$/)
    expect(check.html).toContain('<h6>LOOK FOR</h6>')
  })
})

it('has About this lesson, then a row per slide named as in the slide list', () => {
  const spec = stored((s) => (s.slides![1]!.title = ' '))
  const rows = areas(spec)
  expect(rows.map(({ key }) => key)).toEqual([
    'about',
    ...spec.slides!.map((_, index) => `slide:${index + 1}`),
  ])
  expect(rows.slice(0, 3).map(({ label }) => label)).toEqual([
    'About this lesson',
    `Slide 1 · ${spec.slides![0]!.title}`,
    'Slide 2 · Untitled slide',
  ])
  expect(rows[0]!.html).toContain('<h6>Before class')
  expect(rows[0]!.html).toContain('<h6>Goals: speaker notes · Say')
})

describe('comparing two versions', () => {
  const specs = new Map<number, Spec>()
  const findByID = vi.fn(async ({ id }: { id: number }) => ({ id, spec: specs.get(id) }))
  const payload = { logger: { warn: vi.fn() }, findByID } as never
  const diff = (from: Spec, to: Spec) => {
    specs.set(1, from).set(2, to)
    return diffDeckVersionsCached(payload, 1, 2)
  }
  const changed = (groups: CompareGroup[]) => groups.filter((g) => g.changed).map((g) => g.key)

  beforeEach(() => {
    vi.clearAllMocks()
    getArtifact.mockResolvedValue(null)
    putArtifact.mockResolvedValue(undefined)
  })

  it('marks only the changed slide, removed words in the old pane and added words in the new', async () => {
    const before = stored()
    const groups = await diff(
      before,
      stored((s) => (s.slides![2]!.notes!.say![0]!.value = 'Talk to your neighbour.')),
    )
    expect(groups).toHaveLength(before.slides!.length + 1)
    expect(changed(groups)).toEqual(['slide:3'])
    const row = groups[3]!
    if (!row.changed) throw new Error('slide 3 is unchanged')
    expect(row).toMatchObject({ presence: 'both', structureOnly: false, lesson: null })
    expect(row.oldHtml).toContain('data-match-type="delete"')
    expect(row.oldHtml).not.toContain('neighbour')
    expect(row.newHtml).toMatch(/data-match-type="create">[^<]*neighbour/)
  })

  it.each([
    ['Read the scale.', 'Read the label.'],
    ['Read the scale.', ''],
    ['', 'Read the scale.'],
    ['Read the scale.', 'Read\nthe scale.'],
  ])('keeps the full slide and flags only the differing field (%j → %j)', async (was, now) => {
    const withNote = (value: string) =>
      ({
        slides: [slide({ notes: { say: [{ value }], look_for: [{ value: 'Two ideas.' }] } })],
      }) as Spec
    const row = (await diff(withNote(was), withNote(now)))[1]!
    if (!row.changed) throw new Error('the slide is unchanged')
    for (const [html, note] of [
      [row.oldHtml, was],
      [row.newHtml, now],
    ] as const) {
      const pane = window.document.createElement('template')
      pane.innerHTML = html
      const headings = (tag: string) =>
        [...pane.content.querySelectorAll(tag)].map((heading) => heading.textContent)
      expect(headings('h6')).toEqual(note ? ['Title', 'Say', 'Look for'] : ['Title', 'Look for'])

      // Apply the same filter markers as CompareFilter's stylesheet.
      pane.content.querySelectorAll('[data-changed="false"]').forEach((node) => node.remove())
      expect(headings('h5')).toEqual(note ? ['Teacher notes'] : [])
      expect(headings('h6')).toEqual(note ? ['Say'] : [])
    }
  })

  it.each([
    ['<', '&lt;', '>', '&gt;'],
    ['&', '&amp;', '+', '+'],
    ['😀', '😀', '😁', '😁'],
    // A symbol font's own character, next to one that is diffed through a stand-in.
    ['\uE000 <', '\uE000 &lt;', '\uE001 >', '\uE001 &gt;'],
  ])('marks a changed symbol whole: %s', async (was, wasHtml, now, nowHtml) => {
    const note = (symbol: string) =>
      ({ slides: [slide({ notes: { say: [{ value: `So x ${symbol} 4 & y < 5.` }] } })] }) as Spec
    const row = (await diff(note(was), note(now)))[1]!
    if (!row.changed) throw new Error('the slide is unchanged')
    const rest = ' 4 &amp; y &lt; 5.</p>'
    const plain = (html: string) => html.replace(/<\/?span[^>]*>/g, '')
    expect(plain(row.oldHtml)).toContain(`So x ${wasHtml}${rest}`)
    expect(plain(row.newHtml)).toContain(`So x ${nowHtml}${rest}`)
    expect(row.oldHtml).toContain(`<span data-match-type="delete">${wasHtml}</span>`)
    expect(row.newHtml).toContain(`<span data-match-type="create">${nowHtml}</span>`)
  })

  const TEXT = 'Read the scale.'
  const entries = (...values: string[]) => values.map((value) => ({ value }))
  it.each<[string, (...values: string[]) => Record<string, unknown>]>([
    ['numbered item', (...v) => ({ blocks: [{ type: 'numbered', items: entries(...v) }] })],
    ['note', (...v) => ({ notes: { do: entries(...v) } })],
    ['table cell', (...v) => ({ blocks: [{ type: 'table', rows: [{ cells: entries(...v) }] }] })],
    [
      'table row',
      (...v) => ({
        blocks: [{ type: 'table', rows: v.map((value) => ({ cells: entries('Step', value) })) }],
      }),
    ],
    [
      'notes row of the same name',
      (...v) => ({
        notes: { ordered: v.map((value) => ({ label: 'SAY', items: entries(value) })) },
      }),
    ],
  ])('marks text that moved to another %s', async (_what, fields) => {
    const groups = await diff(
      { slides: [slide(fields(TEXT, ''))] } as Spec,
      { slides: [slide(fields('', TEXT))] } as Spec,
    )
    expect(changed(groups)).toEqual(['slide:1'])
    expect(groups[1]).toMatchObject({
      structureOnly: false,
      oldHtml: expect.stringContaining('data-match-type="delete"'),
      newHtml: expect.stringContaining('data-match-type="create"'),
    })
  })

  it('says when only About this lesson changed', async () => {
    const groups = await diff(
      stored(),
      stored((s) => (s.goals![0]!.value = 'Name three parts of a cell.')),
    )
    expect(changed(groups)).toEqual(['about'])
  })

  it('finds nothing changed when only a picture or another detail differs', async () => {
    const groups = await diff(
      stored(),
      stored((s) => {
        s.slides![0]!.phase = 'model'
        s.hero!.art_id = 'another_picture'
      }),
    )
    expect(changed(groups)).toEqual([])
  })

  it.each([
    ['to-only', 1, 2],
    ['from-only', 2, 1],
  ] as const)('states a slide in one version only (%s)', async (presence, from, to) => {
    const with_ = (count: number) =>
      ({ slides: Array.from({ length: count }, (_, n) => slide({ title: `T${n}` })) }) as Spec
    const groups = await diff(with_(from), with_(to))
    expect(changed(groups)).toEqual(['slide:2'])
    expect(groups.at(-1)).toMatchObject({ label: 'Slide 2 · T1', presence })
  })

  it('caches the pair under its own key, and serves it without reading the versions', async () => {
    const saved = new Map<string, Buffer>()
    getArtifact.mockImplementation(async (key: string) => saved.get(key) ?? null)
    putArtifact.mockImplementation(async (key: string, bytes: Buffer) => void saved.set(key, bytes))
    const first = await diff(stored(), stored())
    const [key] = [...saved.keys()]
    expect(key).toMatch(
      new RegExp(`^deck-text-diff::c\\d+::f${DECK_COMPARE_FORMAT_VERSION}::from:1::to:2$`),
    )
    findByID.mockClear()
    expect(await diffDeckVersionsCached(payload, 1, 2)).toEqual(first)
    expect(findByID).not.toHaveBeenCalled()
  })
})
