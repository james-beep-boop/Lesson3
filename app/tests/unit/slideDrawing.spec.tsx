// @vitest-environment jsdom
/** The quick preview's drawing of a slide (issue 1259), and the pictures it may show. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { load } from 'js-yaml'
import postcss from 'postcss'
import * as sass from 'sass'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CHECK_COLOUR,
  PHASES,
  slideColours,
  slidePreview,
  TITLE_SLIDE_COLOUR,
} from '@/components/DeckEditor/model'
import SlideDrawing from '@/components/DeckEditor/SlideDrawing'
import { usePictures, type Pictures } from '@/components/DeckEditor/usePictures'
import { iconPrefix } from '@/decks/fieldShape'
import { storeDeckSpec } from '@/decks/storage'
import schema from '@/decks/vendor/config/deck_spec.schema.json'
import rawL1 from '@/decks/vendor/fixtures/L1.spec.json'
import rawL9 from '@/decks/vendor/fixtures/L9.spec.json'
import { contrast } from '../helpers/contrast'
import { deckFormState } from '../helpers/deckFormState'
import { pilotV2 } from '../helpers/pilotV2Fixture'

type Block = {
  type: string
  style?: string
  text?: string
  items?: string[]
  rows?: string[][]
}
type Slide = {
  title: string
  subtitle?: string
  phase: string
  check_for_understanding?: boolean
  cfu?: { part: number; question: string; options: string[] }
  blocks: Block[]
}
type Spec = Record<string, unknown> & { slides: Slide[] }

const specs: [string, Spec][] = [
  ['vendored L1', rawL1],
  ['vendored L9', rawL9],
  ['pilot L1', pilotV2[1].spec],
  ['pilot L9', pilotV2[9].spec],
].map(([name, spec]) => [name as string, structuredClone(spec) as unknown as Spec])

/** Reports every box as in view when `show` is called, never before. */
let show: () => void
beforeEach(() => {
  const boxes = new Set<() => void>()
  show = () => act(() => boxes.forEach((seen) => seen()))
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      seen: () => void
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        this.seen = () => callback([{ isIntersecting: true }])
      }
      observe = () => boxes.add(this.seen)
      disconnect = () => boxes.delete(this.seen)
    },
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const draw = (spec: Record<string, unknown>, entry: number | 'deck', pictures: Pictures) =>
  render(
    <SlideDrawing
      slide={slidePreview(deckFormState(storeDeckSpec(spec)), entry)}
      pictures={pictures}
    />,
  ).container

/** One block on a slide of its own. */
const drawBlock = (block: Block, pictures: Pictures = new Map()) => {
  const slide = {
    ...rawL1.slides[1]!,
    check_for_understanding: false,
    blocks: [{ style: 'normal', text: '', ...block }],
  }
  return draw({ ...rawL1, slides: [slide] }, 0, pictures)
}

const flat = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()
const items = (list: Element | null) => [...list!.children].map((li) => li.textContent)

it.each(specs)('draws every slide of %s with all its words', (_name, spec) => {
  spec.slides.forEach((slide, index) => {
    const drawn = flat(draw(spec, index, new Map()).textContent)
    const texts = [
      slide.title,
      slide.subtitle,
      slide.cfu?.question,
      ...(slide.cfu?.part === 1 ? slide.cfu.options : []),
      ...slide.blocks.flatMap(({ type, text, items: listed, rows }) => [
        // An illustration's text is its picture's alt text, never printed (issue 1383).
        ...(type === 'illustration' ? '' : (text ?? ''))
          .split('\n')
          .map((line) => line.replace(/^\s*- /, '')),
        // An illustration's items are its art id and prompt, never shown.
        ...(type === 'illustration' ? [] : (listed ?? [])).flatMap((item) => item.split('::')),
        ...(rows ?? []).flat(),
      ]),
    ]
    for (const text of texts) {
      const words = flat(text)
      // A builder's icon name is not one of the slide's words.
      if (words && !iconPrefix(`${words} :: `)) expect(drawn, `slide ${index + 1}`).toContain(words)
    }
    cleanup()
  })
})

const blockTypes =
  schema.authoring_call_A.properties.slides.items.properties.blocks.items.properties.type.enum

it.each(blockTypes)('draws the words of a %s block, whichever of its fields hold them', (type) => {
  const drawn = drawBlock({
    type,
    text: 'Some text',
    items: ['An item'],
    rows: [['A heading'], ['A cell']],
  }).textContent
  for (const words of ['A heading', 'A cell']) expect(drawn).toContain(words)
  // An illustration's text is its picture's alt text, never printed (issue 1383).
  expect(drawn!.includes('Some text')).toBe(type !== 'illustration')
  // An illustration's items are its art id and prompt, never shown.
  expect(drawn!.includes('An item')).toBe(type !== 'illustration')
})

describe('each block type', () => {
  it('text: a question box, emphasis, a caption and "- " lines', () => {
    for (const style of ['question', 'emphasis', 'caption', 'normal']) {
      const box = drawBlock({ type: 'text', style, text: 'Look.\n- One' }).querySelector(
        `.slide-editor__slide-block--${style}`,
      )!
      expect(within(box as HTMLElement).getByText('Look.').tagName).toBe('P')
      expect(items(box.querySelector('ul'))).toEqual(['One'])
      cleanup()
    }
  })

  it('bullets: a dot without a number', () => {
    const list = drawBlock({ type: 'bullets', items: ['people :: Talk', 'Write'] })
    expect(items(list.querySelector('ul.slide-editor__dots'))).toEqual(['Talk', 'Write'])
    expect(list.querySelectorAll('.slide-editor__dot')).toHaveLength(2)
  })

  it('numbered: the number inside the dot', () => {
    const list = drawBlock({ type: 'numbered', items: ['Talk', 'Write'] }).querySelector('ol')!
    const dots = [...list.querySelectorAll('.slide-editor__dot--number')]
    expect(dots.map((dot) => dot.textContent)).toEqual(['1', '2'])
    expect(items(list)).toEqual(['1Talk', '2Write'])
  })

  it('callout: its text and items in one box', () => {
    const box = drawBlock({ type: 'callout', text: 'bulb :: Think', items: ['Then talk'] })
    expect(box.querySelector('.slide-editor__slide-block--callout')!.textContent).toMatch(
      /Think ?Then talk$/,
    )
  })

  it('table: a heading row, then the other rows', () => {
    const rows = [
      ['Cell', 'Job'],
      ['Root hair', 'Takes in water'],
      ['Guard', ''],
    ]
    const table = drawBlock({ type: 'table', rows }).querySelector('table')!
    const cells = (selector: string) =>
      [...table.querySelectorAll(selector)].map((cell) => cell.textContent)
    expect(cells('thead th')).toEqual(rows[0])
    expect(cells('tbody td')).toEqual(rows.slice(1).flat())
  })

  it('columns, tiles and cards: a box for each item, a column with its heading', () => {
    const columns = drawBlock({ type: 'columns', items: ['Yellow :: I notice', 'Green'] })
    const boxes = columns.querySelector('.slide-editor__boxes--columns')
    expect([...boxes!.querySelectorAll('strong')].map((el) => el.textContent)).toEqual([
      'Yellow',
      'Green',
    ])
    expect(items(boxes)).toEqual(['YellowI notice', 'Green'])
    for (const type of ['tiles', 'cards']) {
      const list = drawBlock({ type, items: ['One', 'Two'] })
      expect(items(list.querySelector(`.slide-editor__boxes--${type}`))).toEqual(['One', 'Two'])
    }
  })

  it.each(['diagram', 'figure'])('%s: a placeholder labelled Diagram, with its words', (type) => {
    const box = drawBlock({ type, text: 'A root hair cell' })
    expect(within(box).getByText('Diagram')).toBeTruthy()
    expect(within(box).getByText('A root hair cell')).toBeTruthy()
    expect(within(box).queryByText('Picture')).toBeNull()
  })

  it('illustration: its own picture, asked for only once it is in view', () => {
    const pictures = new Map([['root_hair', '/api/supporting-files/file/7.png']])
    const box = drawBlock(
      { type: 'illustration', text: 'A root hair', items: ['root_hair', 'A prompt'] },
      pictures,
    )
    expect(box.querySelector('img')).toBeNull()
    show()
    expect(box.querySelector('img')!.getAttribute('src')).toBe('/api/supporting-files/file/7.png')
    expect(within(box).queryByText('Picture')).toBeNull()
    expect(box.textContent).not.toContain('A prompt')

    // One that cannot be read goes back to the placeholder.
    fireEvent.error(box.querySelector('img')!)
    expect(box.querySelector('img')).toBeNull()
    expect(within(box).getByText('Picture')).toBeTruthy()
  })

  it.each([
    [
      'Physics, Greenhouse Effect and Climate Change, slide 8',
      'physc_energy_trace',
      "The Sun, space, the greenhouse gases in the air and Earth's surface. Step 1 goes from the Sun to the surface, step 2 from the surface to the air and step 3 from the air to the surface. Each arrow has a question mark.",
    ],
    [
      'Mathematics, Reflection and Congruence, slide 1',
      'nairobi_thika_matatu_lorry_mirror',
      "A drawing in two views: from above, a lorry following a matatu on the left side of the road while the conductor holds a mirror; and the front of the lorry with two headlamps and an orange lamp on the driver's right.",
    ],
    [
      'Physics, Moments of Equilibrium, slide 6',
      'physc_beam_balance',
      'Two drawings of a ruler on a pencil pivot. First trials: 50 g at 5 cm on the left and 50 g at 10 cm on the right. Balance trial: 100 g at 6 cm on the left; the place of the 50 g mass on the right is to be found.',
    ],
    [
      'Physics, Properties of Waves, slide 1',
      'physc_four_places',
      "Four places with the distance to the reflecting surface: A, a cliff at Hell's Gate, 85 m; B, a valley at Ngong Hills, 170 m; C, a school hall in Kisumu, 12 m; D, the school grounds in Nairobi, 300 m.",
    ],
  ])(
    'illustration description on %s is alt text, not a caption (issue 1383)',
    (_case, artId, text) => {
      const pictures = new Map([[artId, '/api/supporting-files/file/8.png']])
      const box = drawBlock({ type: 'illustration', text, items: [artId] }, pictures)
      expect(box.textContent).not.toContain(text)
      show()
      expect(box.querySelector('img')!.getAttribute('alt')).toBe(text)
      expect(box.textContent).not.toContain(text)
    },
  )

  it('illustration: a changed picture shows after the old one could not be read', () => {
    const slide = {
      ...rawL1.slides[1]!,
      check_for_understanding: false,
      blocks: [
        { style: 'normal', type: 'illustration', text: 'A root hair', items: ['root_hair', 'A'] },
      ],
    }
    const drawing = (url: string) => (
      <SlideDrawing
        slide={slidePreview(deckFormState(storeDeckSpec({ ...rawL1, slides: [slide] })), 0)}
        pictures={new Map([['root_hair', url]])}
      />
    )
    const { container, rerender } = render(drawing('/api/supporting-files/file/7.png'))
    show()
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toBeNull()

    rerender(drawing('/api/supporting-files/file/8.png'))
    expect(container.querySelector('img')!.getAttribute('src')).toBe(
      '/api/supporting-files/file/8.png',
    )
  })
})

it('labels a slide with its phase', () => {
  const labels = [...new Set(specs[0]![1].slides.map(({ phase }) => phase))].map((phase) => {
    const index = specs[0]![1].slides.findIndex((slide) => slide.phase === phase)
    const label = draw(specs[0]![1], index, new Map()).querySelector('.slide-editor__phase')!
    return label.textContent
  })
  expect(labels).toEqual([
    'PREDICT',
    'OBSERVE',
    'EXPLAIN',
    'DRIVING QUESTION BOARD',
    'MODEL BUILDING',
  ])
})

it('draws both parts of a check under the STOP band, with options A to D on part 1 only', () => {
  const spec = structuredClone(pilotV2[9].spec)
  const check = spec.slides[6]!.cfu!
  const first = draw(spec, 6, new Map())
  expect(flat(first.querySelector('.slide-editor__band')!.textContent)).toBe(
    'STOP – Check for understandingEXPLAINSTOP',
  )
  expect(within(first).getByText('Part 1 of 2: Answer')).toBeTruthy()
  expect(items(first.querySelector('.slide-editor__check ol'))).toEqual(
    check.options.map((option, i) => `${'ABCD'[i]}${option}`),
  )

  const second = draw(spec, 7, new Map())
  expect(second.querySelector('.slide-editor__band')!.textContent).toContain(
    'Why did you choose that?',
  )
  expect(within(second).getByText('Part 2 of 2: Reason')).toBeTruthy()
  expect(within(second).getByText(check.question)).toBeTruthy()
  expect(second.querySelector('.slide-editor__check ol')).toBeNull()
})

it.each([
  ['vendored L1', rawL1, ''],
  // Its first text block says the check is still to be written.
  ['vendored L9', rawL9, '[answer option]'],
])(
  'draws a slide of %s marked as a check, without a stored one, as part 1',
  (_name, spec, text) => {
    const marked = spec.slides.flatMap((slide, index) =>
      slide.check_for_understanding ? [{ slide, index }] : [],
    )
    expect(marked.length).toBeGreaterThan(0)
    for (const { slide, index } of marked) {
      const drawn = draw(spec, index, new Map())
      expect(drawn.querySelector('.slide-editor__band')).toBeTruthy()
      expect(items(drawn.querySelector('.slide-editor__check ol'))).toEqual(
        ['A', 'B', 'C', 'D'].map((letter) => letter + text),
      )
      for (const block of slide.blocks) if (block.text) within(drawn).getByText(block.text)
      cleanup()
    }
  },
)

it('draws About this lesson as the title slide, with its picture unless it has none', () => {
  const pictures = new Map([[rawL1.hero.art_id, '/api/supporting-files/file/1.png']])
  const title = draw(rawL1, 'deck', pictures)
  expect(title.querySelector('.slide-editor__drawing--title')).toBeTruthy()
  expect(within(title).getByRole('heading').textContent).toBe(rawL1.lesson_title_short)
  expect(within(title).getByText(rawL1.lesson_oneliner)).toBeTruthy()
  expect(items(title.querySelector('ul'))).toEqual(PHASES.map(({ label }) => label))
  show()
  expect(within(title).getByRole('img', { name: rawL1.hero.alt })).toBeTruthy()

  const without = draw({ ...rawL1, hero: { omit_art: true } }, 'deck', pictures)
  show()
  expect(without.querySelector('img, .slide-editor__slide-picture')).toBeNull()
})

it('takes the phase names and colours from the vendored builder, all readable (WCAG AA)', () => {
  const { phases } = load(
    readFileSync(resolve('src/decks/vendor/config/deck_generation.yaml'), 'utf8'),
  ) as { phases: Record<string, { label: string; hex: string }> }
  expect(PHASES).toEqual(Object.values(phases).map(({ label, hex }) => ({ label, hex: `#${hex}` })))
  const tokens = readFileSync(resolve('src/app/app-tokens.scss'), 'utf8')
  const token = (name: string) => {
    const hex = new RegExp(`--app-${name}: (#[\\da-f]+);`).exec(tokens)![1]!
    return hex.length === 4 ? hex.replace(/[\da-f]/g, '$&$&') : hex
  }
  const white = token('on-accent')
  const pairs: [string, string, string][] = [
    ['check band', white, CHECK_COLOUR],
    ['check label', CHECK_COLOUR, token('surface')],
    ['STOP', white, token('danger')],
    ['title slide', white, TITLE_SLIDE_COLOUR],
    ['option', token('text'), token('surface-soft')],
    ['subtitle', token('text-muted'), token('surface')],
    ...PHASES.flatMap(({ label, hex }): [string, string, string][] => {
      const colours = slideColours(hex)
      return [
        [`${label} label`, colours.onPhase, colours.phase],
        [`${label} box`, token('text'), colours.box],
        [`${label} box heading`, colours.heading, colours.box],
        [`${label} emphasis`, colours.heading, token('surface')],
        [`${label} table heading`, white, colours.tableHead],
      ]
    }),
  ]
  for (const [name, text, background] of pairs) {
    expect(contrast(text, background), name).toBeGreaterThanOrEqual(4.5)
  }
})

describe('finding the pictures', () => {
  function Found({ planVersion = null }: { planVersion?: number | null }) {
    return <p>{JSON.stringify([...usePictures(9, planVersion)])}</p>
  }
  const address = (name: string) => `/api/supporting-files/file/${name}`
  // Ids rise in the order rows are made, as the database's do: a later row is the newer.
  let rowIds = 0
  const file = (
    title: string,
    filename: string | null,
    lessonNumber: number | null,
    lessonKey?: string,
  ) => ({
    id: ++rowIds,
    title,
    filename,
    lessonNumber,
    lessonKey: lessonKey ?? null,
  })
  // The presentation was tracked as lesson 2; the Official order (version 5) has it as lesson 1.
  const deck = { lessonPlan: 3, substrandId: '1.1', lessonNumber: 2, lessonKey: 'ares:osmosis' }
  const osmosis = { lessonId: 'osmosis', number: 1, title: 'Osmosis' }
  const cells = { lessonId: 'cells', number: 2, title: 'Cells' }
  const answers = {
    '/api/decks/9': deck as object | null,
    '/api/lesson-plans/3': { officialVersion: 5 } as object | null,
    '/api/lesson-bundle-versions/5': {
      meta: { substrand_id: '1.1' },
      lessons: [osmosis, cells],
    } as object | null,
    '/api/lesson-bundle-versions/6': {
      meta: { substrand_id: '1.1' },
      lessons: [
        { ...cells, number: 1 },
        { ...osmosis, number: 2 },
      ],
    } as object | null,
    '/api/supporting-files': { docs: [] } as object | null,
  }
  /** Answers each address, with null as one the reader may not read. */
  const serve = (changed: Partial<typeof answers>) => {
    const served: Record<string, object | null> = { ...answers, ...changed }
    const fetched = vi.fn(async (url: string) => {
      const answer = served[new URL(url, 'http://localhost').pathname]
      return answer ? Response.json(answer) : new Response(null, { status: 404 })
    })
    vi.stubGlobal('fetch', fetched)
    return fetched
  }
  const finds = (pictures: [string, string][]) =>
    waitFor(() => expect(screen.getByText(/^\[/).textContent).toBe(JSON.stringify(pictures)))

  it('asks the existing addresses, and keeps the newest of each', async () => {
    const fetched = serve({
      '/api/supporting-files': {
        docs: [
          file('root_hair', 'old.png', 1, 'ares:osmosis'),
          file('root_hair', 'new 1.png', 1, 'ares:osmosis'),
          file('no_file', null, 1, 'ares:osmosis'),
        ],
      },
    })
    render(<Found />)
    await finds([['root_hair', address('new%201.png')]])
    const filesUrl = new URL(fetched.mock.calls.at(-1)![0], 'http://localhost')
    expect(filesUrl.pathname).toBe('/api/supporting-files')
    expect(Object.fromEntries(filesUrl.searchParams)).toMatchObject({
      'where[lessonPlan][equals]': '3',
      'where[kind][equals]': 'deck-art',
      sort: 'id',
    })
  })

  const stored = {
    docs: [
      file('tracked', 'tracked.png', 1, 'ares:osmosis'),
      file('other_lesson', 'other.png', 2, 'ares:cells'),
      file('untracked_1', 'one.png', 1),
      file('untracked_2', 'two.png', 2),
    ],
  }

  it('takes the lesson by its key where its number has changed, as a download does', async () => {
    serve({ '/api/supporting-files': stored })
    render(<Found />)
    await finds([
      ['tracked', address('tracked.png')],
      ['untracked_1', address('one.png')],
    ])
  })

  it('uses the lesson plan version the editor was opened with', async () => {
    const fetched = serve({ '/api/supporting-files': stored, '/api/lesson-plans/3': null })
    render(<Found planVersion={6} />)
    await finds([
      ['tracked', address('tracked.png')],
      ['untracked_2', address('two.png')],
    ])
    expect(fetched.mock.calls.some(([url]) => url.includes('lesson-plans'))).toBe(false)
  })

  it('leaves out a picture with a key and no number, as a download does', async () => {
    serve({
      '/api/supporting-files': {
        docs: [file('retired', 'retired.png', null, 'ares:osmosis'), file('kept', 'kept.png', 1)],
      },
    })
    render(<Found />)
    await finds([['kept', address('kept.png')]])
  })

  it('a newest picture with no file hides the older one, as a download does', async () => {
    serve({
      '/api/supporting-files': {
        docs: [
          file('root_hair', 'old.png', 1, 'ares:osmosis'),
          file('root_hair', null, 1, 'ares:osmosis'),
          file('kept', 'kept.png', 1),
        ],
      },
    })
    render(<Found />)
    await finds([['kept', address('kept.png')]])
  })

  it('takes an older presentation without a key by its number', async () => {
    serve({ '/api/supporting-files': stored, '/api/decks/9': { ...deck, lessonKey: null } })
    render(<Found />)
    await finds([
      ['other_lesson', address('other.png')],
      ['untracked_2', address('two.png')],
    ])
  })

  it.each([
    ['the presentation', { '/api/decks/9': null }, 1],
    ['the lesson plan', { '/api/lesson-plans/3': null }, 2],
    ['its version', { '/api/lesson-bundle-versions/5': null }, 4],
    ['the files', { '/api/supporting-files': null }, 4],
  ])('finds none when the reader may not read %s', async (_name, refused, asked) => {
    const fetched = serve({ '/api/supporting-files': stored, ...refused })
    render(<Found />)
    await waitFor(() => expect(fetched).toHaveBeenCalledTimes(asked))
    await act(async () => {})
    expect(screen.getByText('[]')).toBeTruthy()
  })
})

const adminCss = () =>
  postcss.parse(
    sass.compile(resolve('src/app/(payload)/custom.scss'), { logger: sass.Logger.silent }).css,
  )

it('sizes the drawing from its box, so the big slide and the thumbnails look the same', () => {
  const lone: string[] = []
  let scaled = 0
  adminCss().walkRules((rule) => {
    const drawn = rule.selectors.some((selector) =>
      /__(drawing|phase|columns|dots?|boxes|image|band|stop|check|title-slide|slide-(title|subtitle|block|picture))(?![a-z])/.test(
        selector,
      ),
    )
    if (!drawn || !rule.selector.includes('.slide-editor__')) return
    rule.walkDecls(({ prop, value }) => {
      if (/cqw|--slide-rem/.test(value)) scaled++
      // A fixed length, or one of the page's own text sizes.
      if (/\d(rem|vh|vw)\b|--app-[a-z-]+-size/.test(value)) lone.push(`${rule.selector} ${prop}`)
    })
  })
  expect(lone).toEqual([])
  expect(scaled).toBeGreaterThan(20)
})

it('replaces every fixed text size Payload gives an element the drawing uses', () => {
  const payload = postcss.parse(
    sass.compile(resolve('node_modules/@payloadcms/ui/dist/scss/app.scss'), {
      logger: sass.Logger.silent,
    }).css,
  )
  const used = new Set<string>()
  for (const [, spec] of specs) {
    for (const entry of ['deck' as const, ...spec.slides.keys()]) {
      const drawn = draw(spec, entry, new Map()).querySelectorAll('.slide-editor__drawing *')
      drawn.forEach((element) => used.add(element.localName))
      cleanup()
    }
  }
  const fixed = new Set<string>()
  payload.walkDecls(/^(font-size|line-height)$/, ({ prop, parent }) => {
    for (const selector of (parent as postcss.Rule).selectors ?? []) {
      if (used.has(selector)) fixed.add(`${selector} ${prop}`)
    }
  })
  expect([...fixed].sort()).toEqual(['h3 font-size', 'h3 line-height'])
  const replaced = new Set<string>()
  adminCss().walkRules('.slide-editor__drawing h3', (rule) => {
    rule.walkDecls(({ prop }) => void replaced.add(`h3 ${prop}`))
  })
  expect([...replaced]).toEqual(expect.arrayContaining([...fixed]))
})

it('keeps the slide list’s phone layout out of the thumbnails', () => {
  const css = adminCss()
  const { container } = render(
    <nav className="slide-editor__list">
      <ol>
        <li>
          <button className="slide-editor__entry">
            <span className="slide-editor__thumb">
              <SlideDrawing
                slide={slidePreview(deckFormState(storeDeckSpec(pilotV2[9].spec)), 6)}
                pictures={new Map()}
              />
              <SlideDrawing
                slide={slidePreview(
                  deckFormState(storeDeckSpec(rawL1)),
                  rawL1.slides.findIndex(({ blocks }) =>
                    blocks.some(({ type }) => type === 'numbered'),
                  ),
                )}
                pictures={new Map()}
              />
            </span>
          </button>
        </li>
      </ol>
    </nav>,
  )
  const strip: string[] = []
  css.walkRules((rule) => {
    strip.push(...rule.selectors.filter((selector) => selector.includes('.slide-editor__list')))
  })
  const lists = [...container.querySelectorAll('.slide-editor__drawing :is(ol, ul, li)')]
  expect(lists.some((list) => list.matches('ol.slide-editor__dots'))).toBe(true)
  expect(strip.filter((selector) => selector.endsWith('li')).length).toBeGreaterThan(0)
  for (const selector of strip) {
    expect(container.querySelector(selector), selector).toBeTruthy()
    expect(
      lists.filter((list) => list.matches(selector)),
      selector,
    ).toEqual([])
  }
  // The strip's one-line names are inherited, so the drawing sets its own.
  const wraps: string[] = []
  css.walkRules('.slide-editor__drawing', (rule) => {
    rule.walkDecls('white-space', ({ value }) => void wraps.push(value))
  })
  expect(wraps).toEqual(['normal'])
})
