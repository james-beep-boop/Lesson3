// @vitest-environment jsdom
/** The quick preview's drawing of a slide (issue 1259), and the pictures it may show. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { load } from 'js-yaml'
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
  const slide = { ...rawL1.slides[1]!, blocks: [{ style: 'normal', text: '', ...block }] }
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
        ...(text ?? '').split('\n').map((line) => line.replace(/^\s*- /, '')),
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
  for (const words of ['Some text', 'A heading', 'A cell']) expect(drawn).toContain(words)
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
    expect(within(box).getByText('A root hair')).toBeTruthy()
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
  // A slide marked as a check without a stored question has the band too (the vendored L1).
  const marked = rawL1.slides.findIndex((slide) => slide.check_for_understanding)
  expect(draw(rawL1, marked, new Map()).querySelector('.slide-editor__band')).toBeTruthy()
})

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
  function Found({ deck }: { deck: unknown }) {
    return <p>{JSON.stringify([...usePictures(deck)])}</p>
  }
  const answers = (deck: Response, files: Response) => {
    const fetched = vi.fn(async (url: string) => (url.startsWith('/api/decks/') ? deck : files))
    vi.stubGlobal('fetch', fetched)
    return fetched
  }

  it("asks the existing addresses for the lesson's pictures and keeps the newest of each", async () => {
    const fetched = answers(
      Response.json({ lessonPlan: 3, lessonNumber: 2 }),
      Response.json({
        docs: [
          { title: 'root_hair', filename: 'old.png' },
          { title: 'root_hair', filename: 'new 1.png' },
          { title: 'no_file', filename: null },
        ],
      }),
    )
    render(<Found deck={9} />)
    await waitFor(() =>
      expect(screen.getByText(/root_hair/).textContent).toBe(
        JSON.stringify([['root_hair', '/api/supporting-files/file/new%201.png']]),
      ),
    )
    const [deckUrl, filesUrl] = fetched.mock.calls.map(([url]) => new URL(url, 'http://localhost'))
    expect(deckUrl!.pathname).toBe('/api/decks/9')
    expect(filesUrl!.pathname).toBe('/api/supporting-files')
    expect(Object.fromEntries(filesUrl!.searchParams)).toMatchObject({
      'where[lessonPlan][equals]': '3',
      'where[lessonNumber][equals]': '2',
      'where[kind][equals]': 'deck-art',
      sort: 'id',
    })
  })

  it.each([
    ['the presentation', new Response(null, { status: 404 }), Response.json({ docs: [] })],
    [
      'the files',
      Response.json({ lessonPlan: 3, lessonNumber: 2 }),
      new Response(null, { status: 403 }),
    ],
  ])('finds none when the reader may not read %s', async (_name, deck, files) => {
    const fetched = answers(deck, files)
    render(<Found deck={9} />)
    await waitFor(() => expect(fetched).toHaveBeenCalled())
    await act(async () => {})
    expect(screen.getByText('[]')).toBeTruthy()
  })
})
