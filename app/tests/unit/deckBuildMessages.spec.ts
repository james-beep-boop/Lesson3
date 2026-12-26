import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildDeck, buildDeckWithReport, DeckBuildError } from '../../src/decks'
import {
  builderNotes,
  deckEntryPage,
  fitRefusalLines,
  newBuilderErrors,
  OTHER_NOTES,
  plainBuilderMessage,
} from '../../src/decks/buildMessages'
import rawBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import rawL9 from '../../src/decks/vendor/fixtures/L9.spec.json'
import vectorSpec from '../fixtures/lesson3_builder_set_2026-12-25/vectors.spec.json'
import vectorUnit from '../fixtures/lesson3_builder_set_2026-12-25/vectors.unit.json'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2, pilotV2Plan, withAresIds } from '../helpers/pilotV2Fixture'

const bundle = withAresIds(rawBundle)

const spec = pilotDeckSpec()
const second = spec.slides[1]!.title
const longTitle = Array.from({ length: 12 }, () => 'a very long slide title').join(' ')
// A check for understanding is drawn with a fixed banner in place of its title.
const titled = spec.slides.findIndex((slide) => !slide.check_for_understanding)

const TOO_MUCH = "This slide's text doesn't fit, even at the smallest size. Shorten it."
// The builder's slide list for the pilot: the title and teacher slides, then one page per slide.
const SLIDES = [
  'title',
  'how',
  'glance',
  'resources',
  'unitmap',
  'goals',
  ...spec.slides.map((slide) => `phase:${slide.phase}`),
  'summary',
]
const pageOf = (slide: number) => 6 + slide
const SUMMARY = SLIDES.length - 1

/** A builder report with each message's page. */
function report(
  errors: string[] = [],
  errorPages: (number | null)[] = [],
  warnings: string[] = [],
  warningPages: (number | null)[] = [],
) {
  return { errors, errorPages, warnings, warningPages, slides: SLIDES }
}

afterEach(() => vi.unstubAllEnvs())

describe('the builder messages in plain words', () => {
  it.each([
    [
      `title too long for 2 lines at 24pt: '${second}'`,
      `Slide 2 · ${second}: The title is too long for two lines.`,
    ],
    [
      `slide '${second}': content does not fit: needs 6.20 in, has 4.10 in at the minimum legible sizes (shorten the slide or split it)`,
      `Slide 2 · ${second}: This slide's text doesn't fit, even at the smallest size. Shorten it.`,
    ],
    [
      'content does not fit: needs 6.20 in, has 4.10 in at the minimum legible sizes (shorten the slide or split it)',
      "Safety or Summary slide: This slide's text doesn't fit, even at the smallest size. Shorten it.",
    ],
    [
      "title too long for 2 lines at 24pt: 'Summary Table: Lesson 1'",
      'Summary slide: The title is too long for two lines.',
    ],
    [
      `title too long for 2 lines at 24pt: '${spec.safety.title}'`,
      'Safety slide: The title is too long for two lines.',
    ],
    [
      "title too long for 2 lines at 24pt: 'A heading no slide has'",
      'The slide “A heading no slide has”: The title is too long for two lines.',
    ],
    [
      'title slide: title, one-liner and phase list do not fit above the footer (shorten the title or one-liner)',
      "Title slide: The title and one-liner don't fit. Shorten them.",
    ],
    [
      'glance slide too tall: content ends at 7.40 in, footer starts at 6.80 in',
      "At a glance (teacher slide): This slide's text doesn't fit, even at the smallest size. Shorten it.",
    ],
    ['goals do not fit', "Goals slide: The goals don't fit. Shorten them."],
    ['key words do not fit', "Goals slide: The key words don't fit. Shorten them."],
    [
      'key words set at 16pt (below 18pt student minimum)',
      'Goals slide: The key words are smaller than students can easily read. Shorten them.',
    ],
    [
      'unit map: content ends at 7.10 in, footer starts at 6.80 in',
      "Unit map: This slide's text doesn't fit, even at the smallest size. Shorten it.",
    ],
    [
      'slide minutes add up to 38, lesson is 40 minutes',
      "The slides' minutes add up to 38, but the lesson is 40 minutes. Make them match.",
    ],
    [
      "illustration 'cell_hero' has not been generated yet (run scripts/make_art.py)",
      'The picture “cell_hero” is missing. Ask an administrator to upload the files again.',
    ],
    [
      "figure: 1 label(s) moved clear of lines and other labels: 'B'",
      "The label 'B' on the drawing was moved to keep it clear of lines. Check that it is still by the right part.",
    ],
    [
      "figure: 3 label(s) moved clear of lines and other labels: 'O', 'B', 'C'",
      "The labels 'O', 'B', 'C' on the drawing were moved to keep them clear of lines. Check that they are still by the right parts.",
    ],
    [
      'figure: 2 grid tick label(s) left out (both sides obstructed): 0, −1',
      'There was no clear space on the drawing for these numbers on its axes, so they were left out: 0, −1.',
    ],
    [
      "figure: label 'root hair' crosses a line, shape or another label and has no clear place nearby (move the points apart, shorten the label or drop it)",
      'The label “root hair” on the drawing crosses a line, and there is no clear space near it. Only ARES can change the drawing.',
    ],
    [
      'unit map: 26 lessons drawn in 3 columns at 14 pt',
      'Unit map: The 26 lessons are in 3 columns of small text. Check that students can read them.',
    ],
    [
      'quiz questions with no slide in their phase (no link placed): q03, q10',
      'Quiz questions with no link in the presentation: 3, 10. No slide suits them.',
    ],
    [
      "quiz questions with no slide in their phase (no link placed): question 2 of the predict phase has no registry record (data/quiz_registry.json is older than the lesson's quiz file; not regenerated, to keep IDs stable)",
      'Quiz questions with no link because the quiz records are out of date: Predict question 2. The slides are not the cause. Only ARES can update the records.',
    ],
    [
      "quiz questions with no slide in their phase (no link placed): q03, question 2 of the predict phase has no registry record (data/quiz_registry.json is older than the lesson's quiz file; not regenerated, to keep IDs stable), question 1 of the dqb phase has no registry record (data/quiz_registry.json is older than the lesson's quiz file; not regenerated, to keep IDs stable)",
      'Quiz questions with no link in the presentation: 3. No slide suits them. Quiz questions with no link because the quiz records are out of date: Predict question 2, Driving Question Board question 1. The slides are not the cause. Only ARES can update the records.',
    ],
    [
      'quiz questions with no slide in their phase (no link placed): something new',
      'Some quiz questions have no link in the presentation.',
    ],
    [
      'goals caption does not fit',
      "Goals slide: The caption under the goals doesn't fit. Shorten it.",
    ],
    ['CFU slide content ends at 7.10 in, footer starts at 6.80 in', TOO_MUCH],
  ])('says %j as %j', (message, plain) => {
    expect(plainBuilderMessage(message, spec)).toBe(plain)
  })

  it('keeps a message it does not know as the builder wrote it, under Other notes', () => {
    const unknown = "diagram 'cell_parts': unknown labels nucleus"
    expect(plainBuilderMessage(unknown, spec)).toBeNull()
    const notes = builderNotes(
      report([`title too long for 2 lines at 24pt: '${second}'`, unknown], [null, null]),
      spec,
    )
    expect(notes.errors).toEqual([
      { text: `Slide 2 · ${second}: The title is too long for two lines.`, plain: true },
      { text: unknown, plain: false },
    ])
    expect(fitRefusalLines(notes.errors)).toEqual([
      `Slide 2 · ${second}: The title is too long for two lines.`,
      `${OTHER_NOTES}:`,
      unknown,
    ])
  })

  it('names the slide from the page the builder was drawing, not the title it quotes', () => {
    const shared = structuredClone(spec)
    shared.slides[5]!.title = 'Discuss'
    shared.slides[6]!.title = 'Discuss'
    const overflow = "slide 'Discuss': content does not fit: needs 6.20 in, has 4.10 in"
    expect(builderNotes(report([overflow], [pageOf(6)]), shared).errors).toEqual([
      { text: `Slide 7 · Discuss: ${TOO_MUCH}`, plain: true },
    ])
    // With no page, every slide with that title is named rather than the first.
    expect(builderNotes(report([overflow], [null]), shared).errors).toEqual([
      { text: `Slide 6 or 7 · Discuss: ${TOO_MUCH}`, plain: true },
    ])
    // A message that quotes no title is named by its page when it is known.
    expect(
      builderNotes(report(['content does not fit: needs 3 in, has 2 in'], [SUMMARY]), spec)
        .errors[0]!.text,
    ).toBe(`Summary slide: ${TOO_MUCH}`)
    expect(
      builderNotes(report([], [], ['quiz link row wider than the slide area'], [pageOf(2)]), spec)
        .warnings[0]!.text,
    ).toBe(`Slide 3 · ${spec.slides[2]!.title}: A row of quiz links is wider than the slide.`)
  })

  it('refuses only the problems the version did not already have on the same page', () => {
    const missing = "illustration 'x' has not been generated yet (run scripts/make_art.py)"
    const goals = 'goals do not fit'
    const fits = (title: string, needs: string) =>
      `slide '${title}': content does not fit: needs ${needs} in, has 4.10 in at the minimum legible sizes`
    const retitled = structuredClone(spec)
    retitled.slides[5]!.title = 'Plants'
    const texts = (notes: { text: string }[]) => notes.map(({ text }) => text)
    const newer = (edited: Parameters<typeof report>, before: Parameters<typeof report>) =>
      texts(
        newBuilderErrors(
          { report: report(...edited), spec: retitled },
          { report: report(...before), spec },
        ),
      )

    expect(
      newer(
        [
          [missing, goals],
          [1, 5],
        ],
        [[missing], [1]],
      ),
    ).toEqual(["Goals slide: The goals don't fit. Shorten them."])
    expect(newer([[missing], [1]], [[missing], [1]])).toEqual([])
    expect(
      newer(
        [
          [goals, goals],
          [5, 5],
        ],
        [[goals], [5]],
      ),
    ).toHaveLength(1)
    // The same slide still overflows after its title and words changed: not the edit's problem.
    const before = spec.slides[5]!.title
    expect(
      newer([[fits('Plants', '6.90')], [pageOf(5)]], [[fits(before, '6.20')], [pageOf(5)]]),
    ).toEqual([])
    // The same message on another slide is new.
    expect(
      newer([[fits('Plants', '6.20')], [pageOf(5)]], [[fits('Plants', '6.20')], [pageOf(6)]]),
    ).toEqual([`Slide 6 · Plants: ${TOO_MUCH}`])
    // A message the table does not know, quoting the slide's title, is compared without it.
    const unknown = (title: string) =>
      `slide '${title}' shows resource r1, which the glance notes mark DO NOT USE`
    expect(newer([[unknown('Plants')], [pageOf(5)]], [[unknown(before)], [pageOf(5)]])).toEqual([])
    expect(newer([[unknown('Plants')], [pageOf(5)]], [])).toEqual([unknown('Plants')])
  })
})

describe('the real builder', () => {
  it('leaves no note in the builder’s own words for the test presentations', async () => {
    vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
    const vectorLesson = vectorUnit.LESSONS.find(({ lessonId }) => lessonId === vectorSpec.lessonId)
    const texts: string[] = []
    for (const [built, plan, lesson] of [
      [spec, bundle, 1],
      [rawL9, bundle, 9],
      [pilotV2[1].spec, pilotV2Plan(), 1],
      [pilotV2[9].spec, pilotV2Plan(), 9],
      [vectorSpec, vectorUnit, vectorLesson!.number],
    ] as const) {
      const { report } = await buildDeckWithReport(built, plan, lesson)
      const { errors, warnings } = builderNotes(report, built)
      expect([...errors, ...warnings].filter(({ plain }) => !plain)).toEqual([])
      texts.push(...warnings.map(({ text }) => text))
    }
    expect(texts.length).toBeGreaterThan(5)
    for (const text of texts) expect(text).toMatch(/^Slide \d+ · /)
  }, 40_000)

  it('reports a far too long title, finds each entry’s page and still writes the file', async () => {
    vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
    const clean = await buildDeckWithReport(spec, bundle, 1)
    expect(clean.report.errors).toEqual([])
    // About this lesson is the title slide; each spec slide follows the teacher slides, in order.
    expect(deckEntryPage(clean.report.slides, null)).toBe(0)
    const first = deckEntryPage(clean.report.slides, 0)
    expect(clean.report.slides.slice(0, first)).toEqual([
      'title',
      'how',
      'glance',
      'resources',
      'unitmap',
      'goals',
    ])
    expect(
      spec.slides.map((_, index) => deckEntryPage(clean.report.slides, index) - first),
    ).toEqual(spec.slides.map((_, index) => index))
    expect(deckEntryPage(clean.report.slides, spec.slides.length)).toBe(-1)

    const edited = structuredClone(spec)
    edited.slides[titled]!.title = longTitle
    const { pptx, report } = await buildDeckWithReport(edited, bundle, 1)
    expect(pptx).not.toBeNull()
    expect(builderNotes(report, edited).errors).toContainEqual({
      text: `Slide ${titled + 1} · ${longTitle}: The title is too long for two lines.`,
      plain: true,
    })
    // The build error retains the detailed notes for the server log.
    const refusal = await buildDeck(edited, bundle, 1).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(DeckBuildError)
    expect((refusal as DeckBuildError).lines.join('\n')).toContain(
      'The title is too long for two lines.',
    )
  }, 40_000)

  it('names the overflowing one of two slides with the same title, and keeps an old overflow', async () => {
    vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
    const shared = structuredClone(spec)
    shared.slides[5]!.title = 'Discuss'
    shared.slides[6]!.title = 'Discuss'
    const block = shared.slides[6]!.blocks.find((b) => b.type === 'text') as { text: string }
    block.text = Array.from({ length: 60 }, () => 'Cells divide to close the cut.').join(' ')
    const before = await buildDeckWithReport(shared, bundle, 1)
    expect(builderNotes(before.report, shared).errors).toEqual([
      { text: `Slide 7 · Discuss: ${TOO_MUCH}`, plain: true },
    ])

    // Retitled and with a word changed, the slide still overflows, as it already did.
    const retitled = structuredClone(shared)
    retitled.slides[6]!.title = 'Plants'
    ;(retitled.slides[6]!.blocks.find((b) => b.type === 'text') as { text: string }).text =
      block.text.replace('Cells', 'Plant cells')
    const edited = await buildDeckWithReport(retitled, bundle, 1)
    expect(edited.report.errors).toHaveLength(1)
    expect(
      newBuilderErrors(
        { report: edited.report, spec: retitled },
        { report: before.report, spec: shared },
      ),
    ).toEqual([])
    // Overflowing the other slide too is the edit's problem.
    ;(retitled.slides[5]!.blocks.find((b) => b.type === 'text') as { text: string }).text =
      block.text
    const worse = await buildDeckWithReport(retitled, bundle, 1)
    expect(
      newBuilderErrors(
        { report: worse.report, spec: retitled },
        { report: before.report, spec: shared },
      ),
    ).toEqual([{ text: `Slide 6 · Discuss: ${TOO_MUCH}`, plain: true }])
  }, 60_000)

  it('turns data the builder cannot read into its one error, with no file', async () => {
    const lessons = bundle.LESSONS.map((lesson) => ({ ...lesson, duration: '40 min' }))
    const { pptx, report } = await buildDeckWithReport(spec, { ...bundle, LESSONS: lessons }, 1)
    expect(pptx).toBeNull()
    expect(report.errors).toEqual([expect.stringContaining("duration '40 min'")])
    expect(builderNotes(report, spec).errors[0]!.plain).toBe(false)
  }, 20_000)

  it('puts IDs the builder cannot read, or a spec for another lesson, into plain words', async () => {
    // Lesson3 accepts any 8 capitals or digits; the builder only ARES's alphabet (no I, L, O, U).
    const lessons = bundle.LESSONS.map((lesson) => ({ ...lesson, lessonId: 'ARES-L-ILOU0000' }))
    const unreadable = await buildDeckWithReport(spec, { ...bundle, LESSONS: lessons }, 1)
    expect(unreadable.pptx).toBeNull()
    expect(builderNotes(unreadable.report, spec).errors).toEqual([
      {
        text: "The lesson plan's ARES IDs are not in the right form. Upload the newer version of the plan to build its presentation.",
        plain: true,
      },
    ])

    const another = await buildDeckWithReport({ ...spec, lessonId: 'ARES-L-00000000' }, bundle, 1)
    expect(another.pptx).toBeNull()
    expect(fitRefusalLines(builderNotes(another.report, spec).errors)).toEqual([
      'This presentation was made for a different lesson. Upload the presentation made for this lesson.',
    ])
  }, 20_000)
})
