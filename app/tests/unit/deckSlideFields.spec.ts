/**
 * Three optional presentation fields that come only from ARES (issue 1277): a title slide with no
 * picture (`hero.omit_art`), where a slide's task is printed (`materials_cue`) and a block's column
 * vectors (`vectors`). Until the builder that draws them arrives, such a presentation is stored but
 * not built.
 */
import { describe, expect, it } from 'vitest'

import { buildDeck, buildDeckWithReport, DeckBuildError } from '../../src/decks'
import { buildAidsZip } from '../../src/decks/buildAids'
import { builderNotes, newBuilderErrors } from '../../src/decks/buildMessages'
import { deckImportFingerprint } from '../../src/decks/importFiles'
import { deckArtIds, deckSpecErrors } from '../../src/decks/spec'
import {
  comparableDeckContent,
  deckFieldErrors,
  deckFieldSplit,
  readDeckSpec,
  storeDeckSpec,
} from '../../src/decks/storage'
import { applyCapture, projectCapture } from '../../src/lib/editRecovery/projection'
import { deckSeries } from '../../src/lib/versionSeries'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2, pilotV2Plan } from '../helpers/pilotV2Fixture'

type Doc = Record<string, unknown>
type Spec = Doc & {
  hero: Doc
  slides: (Doc & { title: string; blocks: (Doc & { vectors?: unknown })[] })[]
}
type Stored = Doc & {
  hero: Doc
  slides: (Doc & {
    title: string
    materials_cue?: unknown
    blocks: (Doc & { vectors: { name: string; rows: { value: string }[] }[] })[]
  })[]
}

const NEWER = "This presentation needs a newer version of Content Manager's slide builder."
const CUE = 'Task GS12 is in the Student Materials document for this unit.'
const VECTORS = [
  { name: 'KW', rows: ['−6', '5'] },
  { name: '', rows: [] },
]
const plain = () => structuredClone(pilotDeckSpec()) as unknown as Spec
const using = (...changes: ((spec: Spec) => void)[]) => {
  const spec = plain()
  changes.forEach((change) => change(spec))
  return spec
}
const omitArt = (spec: Spec) => void (spec.hero = { omit_art: true })
const cue = (spec: Spec) => void (spec.slides[1]!.materials_cue = CUE)
const vectors = (spec: Spec) => void (spec.slides[1]!.blocks[1]!.vectors = VECTORS)
const everyField = () => using(omitArt, cue, vectors)
const uses: [string, () => Spec][] = [
  ['no title picture', () => using(omitArt)],
  ['a materials line', () => using(cue)],
  ['column vectors', () => using(vectors)],
  [
    'an empty list of vectors',
    () => using((spec) => void (spec.slides[1]!.blocks[1]!.vectors = [])),
  ],
  ['all three', everyField],
]

/** What Postgres and Payload give back: null in every column the spec has no value for. */
function asStored(spec: Spec): Stored {
  const stored = storeDeckSpec(spec) as Stored
  let next = 0
  const withIds = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map((row) => ({ ...(withIds(row) as Doc), id: `row-${next++}` }))
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, withIds(child)]))
        : value
  stored.hero = {
    art_id: null,
    prompt: null,
    alt: null,
    icon: null,
    omit_art: null,
    ...stored.hero,
  }
  stored.slides = stored.slides.map((slide) => ({
    materials_cue: null,
    ...slide,
    blocks: slide.blocks.map((block) => ({
      vectors_listed: null,
      ...block,
      vectors: block.vectors ?? [],
    })),
  }))
  return withIds(stored) as Stored
}

describe('uploading', () => {
  it.each(uses)('accepts a presentation with %s and reads back the uploaded file', (_, make) => {
    const spec = make()
    expect(deckSpecErrors(spec)).toEqual([])
    const read = readDeckSpec(asStored(spec)) as Spec
    // The pilot has empty optional lists, which stored rows cannot tell from none.
    const before = readDeckSpec(asStored(plain())) as Spec
    for (const key of Object.keys(spec)) {
      if (key in before) expect(read[key], key).toEqual(spec[key])
    }
    expect(Object.keys(read)).toEqual(Object.keys(before))
    expect(deckFieldErrors({ spec: asStored(spec) })).toEqual([])
  })

  it('reads a presentation without the fields as before', () => {
    const read = readDeckSpec(asStored(plain())) as Spec
    expect(read.hero).toEqual(plain().hero)
    expect(read.slides).toEqual(plain().slides)
    // A cover with nothing stored in it keeps its four empty fields and gains no `omit_art`.
    const empty = asStored(plain())
    empty.hero = { art_id: null, prompt: null, alt: null, icon: null, omit_art: null }
    expect((readDeckSpec(empty) as Spec).hero).toEqual({
      art_id: '',
      prompt: '',
      alt: '',
      icon: '',
    })
  })

  it('refuses every wrong form, naming the field', () => {
    const hero = (value: unknown) => (spec: Spec) => void ((spec as Doc).hero = value)
    const block = (value: unknown) => (spec: Spec) =>
      void (spec.slides[1]!.blocks[1]!.vectors = value)
    const omit = 'hero.omit_art: must be true, with nothing else in hero'
    const at = 'slides[1].blocks[1].vectors'
    const cases: [string[], (spec: Spec) => void][] = [
      [[omit], hero({ omit_art: false })],
      [[omit], hero({ omit_art: 'true' })],
      [[omit], hero({ omit_art: null })],
      ...['art_id', 'prompt', 'alt', 'icon', 'other'].map((key): [string[], (s: Spec) => void] => [
        [omit],
        hero({ omit_art: true, [key]: '' }),
      ]),
      [[omit], hero({ ...plain().hero, omit_art: false })],
      [
        ['art_id', 'prompt', 'alt', 'icon'].map((key) => `hero.${key}: required field missing`),
        hero({}),
      ],
      [['hero: expected object, got null'], hero(null)],
      [
        ['slides[1].materials_cue: expected string, got array'],
        (spec) => void (spec.slides[1]!.materials_cue = [CUE]),
      ],
      [
        ['slides[1].materials_cue: expected string, got null'],
        (spec) => void (spec.slides[1]!.materials_cue = null),
      ],
      ...['First line\nSecond line', 'First\r\nSecond', 'First\u2028Second', `${CUE}\n`].map(
        (lines): [string[], (s: Spec) => void] => [
          ['slides[1].materials_cue: use one line of text, with no line breaks'],
          (spec) => void (spec.slides[1]!.materials_cue = lines),
        ],
      ),
      [[`${at}: expected array, got object`], block({ name: 'KW', rows: ['1'] })],
      [[`${at}[0].rows: required field missing`], block([{ name: 'KW' }])],
      [[`${at}[0].name: required field missing`], block([{ rows: ['1'] }])],
      [[`${at}[0].unit: unexpected key`], block([{ name: 'KW', rows: ['1'], unit: 'm' }])],
      [[`${at}[0].rows[0]: expected string, got number`], block([{ name: 'KW', rows: [-6] }])],
    ]
    for (const [errors, change] of cases) expect(deckSpecErrors(using(change))).toEqual(errors)
  })

  it('looks for no cover picture when there is none', () => {
    // The pilot shows its cover picture on a slide too, so give the cover one of its own.
    const covered = using((spec) => void (spec.hero.art_id = 'cover_only'))
    const [cover, ...others] = [...deckArtIds(covered)]
    expect(cover).toBe('cover_only')
    expect([...deckArtIds(using(omitArt))]).toEqual(others)
  })

  it('counts the same file as no change, and a new cue or vector as one', () => {
    const imported = (raw: Spec) =>
      deckImportFingerprint({ raw, title: '', lessonNumber: 1, artIds: new Set() })
    const content = (raw: Spec) => comparableDeckContent({ spec: asStored(raw) })
    for (const key of [imported, content]) {
      expect(key(everyField())).toBe(key(everyField()))
      const base = key(everyField())
      for (const change of [
        (spec: Spec) => void (spec.slides[1]!.materials_cue = 'Task GS13'),
        (spec: Spec) => void delete spec.slides[1]!.materials_cue,
        (spec: Spec) => void (spec.slides[1]!.blocks[1]!.vectors = [{ name: 'KW', rows: ['−6'] }]),
        (spec: Spec) => void delete spec.slides[1]!.blocks[1]!.vectors,
        (spec: Spec) => void (spec.slides[1]!.blocks[1]!.vectors = []),
        (spec: Spec) => void (spec.hero = plain().hero),
      ]) {
        expect(key(using(omitArt, cue, vectors, change))).not.toBe(base)
      }
    }
  })
})

describe('saving an edited presentation', () => {
  const save = (source: { spec: Stored }, edit: (spec: Stored) => void, admin: boolean) => {
    const candidate = structuredClone(source)
    edit(candidate.spec)
    const prepared = deckFieldSplit.prepare(candidate, source, true)
    return deckFieldSplit.restrict(prepared, source, admin, (message) => {
      throw new Error(message)
    }) as { spec: Stored }
  }

  describe.each([
    ['a teacher with editing access', false],
    ['an administrator', true],
  ])('as %s', (_, admin) => {
    it('keeps all three fields when a word changes', () => {
      const saved = save(
        { spec: asStored(everyField()) },
        (spec) => void (spec.slides[1]!.title = 'A new title'),
        admin,
      )
      const expected = readDeckSpec(asStored(everyField())) as Spec
      expected.slides[1]!.title = 'A new title'
      expect(readDeckSpec(saved.spec)).toEqual(expected)
      expect(deckFieldErrors(saved)).toEqual([])
    })

    it('keeps an empty list of vectors, whatever the form sends for it', () => {
      const source = asStored(using((spec) => void (spec.slides[1]!.blocks[1]!.vectors = [])))
      for (const edit of [
        () => {},
        // The editor is never sent the hidden mark, and a hand-made request can't clear it.
        (spec: Stored) => void delete spec.slides[1]!.blocks[1]!.vectors_listed,
        (spec: Stored) => void (spec.slides[1]!.blocks[1]!.vectors_listed = false),
      ]) {
        const saved = save({ spec: source }, edit, admin)
        const { slides } = readDeckSpec(saved.spec) as Spec
        expect(slides[1]!.blocks[1]!.vectors).toEqual([])
        expect(slides[1]!.blocks[0]).not.toHaveProperty('vectors')
      }
    })

    it('refuses a change to any of them', () => {
      const vector = (spec: Stored) => spec.slides[1]!.blocks[1]!.vectors
      const edits: [string, (spec: Stored) => void][] = [
        ['Hero › omit art', (spec) => void (spec.hero.omit_art = false)],
        ['Slide 2 › materials cue', (spec) => void (spec.slides[1]!.materials_cue = 'Elsewhere')],
        ['Slide 2 › materials cue', (spec) => void (spec.slides[1]!.materials_cue = null)],
        ['Slide 1 › materials cue', (spec) => void (spec.slides[0]!.materials_cue = CUE)],
        ['Slide 2 › blocks 2 › vectors 1 › name', (spec) => void (vector(spec)[0]!.name = 'AB')],
        [
          'Slide 2 › blocks 2 › vectors 1 › rows 2',
          (spec) => void (vector(spec)[0]!.rows[1]!.value = '6'),
        ],
        ['Slide 2 › blocks 2 › vectors 1 › rows', (spec) => void vector(spec)[0]!.rows.pop()],
        ['Slide 2 › blocks 2 › vectors', (spec) => void vector(spec).pop()],
        [
          'Slide 1 › blocks 1 › vectors',
          (spec) => void spec.slides[0]!.blocks[0]!.vectors.push(vector(spec)[0]!),
        ],
      ]
      for (const [field, edit] of edits) {
        expect(() => save({ spec: asStored(everyField()) }, edit, admin), field).toThrow(
          new RegExp(`^${field} can't be (changed|added to)`),
        )
      }
      // Nor can a presentation that has a cover picture lose it this way.
      expect(() =>
        save({ spec: asStored(plain()) }, (spec) => void (spec.hero.omit_art = true), admin),
      ).toThrow("Hero › omit art can't be changed.")
    })

    it('does not take cover words for a slide that has no picture', () => {
      const saved = save(
        { spec: asStored(everyField()) },
        (spec) => void (spec.hero.alt = 'A bean'),
        admin,
      )
      expect(deckFieldErrors(saved)).toEqual([
        { path: 'spec', message: 'hero.omit_art: must be true, with nothing else in hero' },
      ])
      // A form that sends the empty fields back as empty text or `false` changes nothing.
      const same = save(
        { spec: asStored(everyField()) },
        (spec) => void (spec.hero.alt = ''),
        admin,
      )
      expect((readDeckSpec(same.spec) as Spec).hero).toEqual({ omit_art: true })
      const off = save(
        { spec: asStored(plain()) },
        (spec) => void (spec.hero.omit_art = false),
        admin,
      )
      expect((readDeckSpec(off.spec) as Spec).hero).toEqual(plain().hero)
    })
  })

  it('restores a draft without giving the title slide a cover', () => {
    const source = { spec: asStored(everyField()) }
    const edited = structuredClone(source)
    edited.spec.slides[1]!.title = 'A draft title'
    const { doc } = applyCapture(
      source,
      projectCapture(edited, deckSeries.versions),
      deckSeries.versions,
    )
    expect(readDeckSpec(doc.spec)).toEqual(readDeckSpec(edited.spec))
  })
})

describe('building before the new builder arrives', () => {
  const lesson = (change: (spec: Spec) => void) => {
    const spec = structuredClone(pilotV2[1].spec) as unknown as Spec
    change(spec)
    return spec
  }

  it.each([
    ['no title picture', omitArt],
    ['a materials line', cue],
    ['column vectors', (spec: Spec) => void (spec.slides[0]!.blocks[0]!.vectors = VECTORS)],
  ])('refuses a presentation with %s in plain words', async (_, change) => {
    const spec = lesson(change)
    const error = await buildDeck(spec, pilotV2Plan(), 1).catch((err: unknown) => err)
    expect(error).toBeInstanceOf(DeckBuildError)
    expect((error as DeckBuildError).lines).toEqual([NEWER])
    // The editor's real slide shows the same words, and a word edit can still be saved.
    const { pptx, report } = await buildDeckWithReport(spec, pilotV2Plan(), 1)
    expect(pptx).toBeNull()
    expect(builderNotes(report, spec).errors).toEqual([{ text: NEWER, plain: true }])
    expect(newBuilderErrors({ report, spec }, { report, spec })).toEqual([])
    // The teacher aids ZIP would silently lack its reference figures.
    await expect(
      buildAidsZip(spec, pilotV2Plan(), 1, pilotV2[1].aids, new Date(0)),
    ).rejects.toThrow(NEWER)
  })
})
