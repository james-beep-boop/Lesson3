import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildDeck, buildDeckWithReport } from '../../src/decks'
import {
  builderNotes,
  deckEntryPage,
  fitRefusalLines,
  newBuilderErrors,
  OTHER_NOTES,
  plainBuilderMessage,
} from '../../src/decks/buildMessages'
import bundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const spec = pilotDeckSpec()
const second = spec.slides[1]!.title
const longTitle = Array.from({ length: 12 }, () => 'a very long slide title').join(' ')
// A check for understanding is drawn with a fixed banner in place of its title.
const titled = spec.slides.findIndex((slide) => !slide.check_for_understanding)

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
      'The picture “cell_hero” is missing. Ask an administrator to upload the ARES files again.',
    ],
  ])('says %j as %j', (message, plain) => {
    expect(plainBuilderMessage(message, spec)).toBe(plain)
  })

  it('keeps a message it does not know as the builder wrote it, under Other notes', () => {
    const unknown = "diagram 'cell_parts': unknown labels nucleus"
    expect(plainBuilderMessage(unknown, spec)).toBeNull()
    const notes = builderNotes(
      { errors: [`title too long for 2 lines at 24pt: '${second}'`, unknown], warnings: [] },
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

  it('refuses only the errors the version did not already have, counting repeats', () => {
    const missing = "illustration 'x' has not been generated yet (run scripts/make_art.py)"
    const goals = 'goals do not fit'
    expect(newBuilderErrors([missing, goals], [missing])).toEqual([goals])
    expect(newBuilderErrors([missing], [missing])).toEqual([])
    expect(newBuilderErrors([goals, goals], [goals])).toEqual([goals])
  })
})

describe('the real builder', () => {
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
    await expect(buildDeck(edited, bundle, 1, new Date(0))).rejects.toThrow(
      /Lesson 1 deck failed to render:\ntitle too long for 2 lines/,
    )
  }, 40_000)

  it('turns data the builder cannot read into its one error, with no file', async () => {
    const lessons = bundle.LESSONS.map((lesson) => ({ ...lesson, duration: '40 min' }))
    const { pptx, report } = await buildDeckWithReport(spec, { ...bundle, LESSONS: lessons }, 1)
    expect(pptx).toBeNull()
    expect(report.errors).toEqual([expect.stringContaining("duration '40 min'")])
    expect(builderNotes(report, spec).errors[0]!.plain).toBe(false)
  }, 20_000)
})
