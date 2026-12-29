/**
 * The deck builder's error and warning text (the vendored `build_deck.js` and its `lib/`) in short
 * words a teacher can act on, naming the slide (issue 656). A message this table does not know is
 * kept as the builder wrote it; the editor lists those under "Other notes from the builder".
 *
 * The slide is named from the page the builder was drawing when it wrote the message
 * (`errorPages`/`warningPages`, recorded by `buildDeckWithReport`), not from the title the message
 * quotes: two slides can share a title. The quoted title is used only when the page is unknown.
 */
import { isObject } from '../ingest/resourceLinks'
import { escapeRegExp } from '../lib/escapeRegExp'
import { phases } from './fieldLabels'

/** One builder message: `plain` when it was put into plain words, otherwise the builder's text. */
export type BuilderNote = { text: string; plain: boolean }

type BuilderNotes = { errors: BuilderNote[]; warnings: BuilderNote[] }

/**
 * What the builder returns besides the file: the messages, the builder page each was written on
 * (null when unknown), and its own slide list in order (`title`, the hidden teacher slides, `unitmap`,
 * `goals`, the optional `safety`, one `phase:<phase>` per spec slide, `summary`).
 */
export type DeckBuildReport = {
  errors: string[]
  warnings: string[]
  slides: string[]
  errorPages: (number | null)[]
  warningPages: (number | null)[]
}

/** Where the builder was when it wrote a message: its slide kind and, for a spec slide, its index. */
type BuilderPlace = { kind: string; slide: number | null }

const TOO_MUCH = "This slide's text doesn't fit, even at the smallest size. Shorten it."

/** The words shown when the lesson plan version has no ARES IDs, so the builder cannot run. */
export const NO_PLAN_IDS =
  'This lesson plan has no ARES IDs. Upload the newer version of the plan to build its presentation.'

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

const KIND_NAMES: Record<string, string> = {
  title: 'Title slide',
  how: 'How these lessons work (teacher slide)',
  glance: 'At a glance (teacher slide)',
  resources: 'Resources (teacher slide)',
  unitmap: 'Unit map',
  goals: 'Goals slide',
  safety: 'Safety slide',
  summary: 'Summary slide',
}

/** The builder page `page` of a report: its kind and, for a spec slide, the spec slide's index. */
function builderPlace(slides: string[], page: number | null): BuilderPlace | null {
  const kind = page === null ? undefined : slides[page]
  if (kind === undefined) return null
  if (!/^phase(:|$)/.test(kind)) return { kind, slide: null }
  return {
    kind: 'phase',
    slide: slides.slice(0, page!).filter((k) => /^phase(:|$)/.test(k)).length,
  }
}

/**
 * The slide a message belongs to, named as the editor's slide list names it: from the page when it
 * is known, else from the title the message quotes. A title several slides share names them all.
 */
function slideNamed(title: string, spec: unknown, place: BuilderPlace | null): string {
  const slides = isObject(spec) && Array.isArray(spec.slides) ? spec.slides : []
  if (place?.slide != null) {
    const current = slides[place.slide]
    const shown = (isObject(current) && text(current.title)) || title.trim()
    return `Slide ${place.slide + 1} · ${shown}`
  }
  if (place && KIND_NAMES[place.kind]) return KIND_NAMES[place.kind]!
  const numbers = slides.flatMap((slide, index) =>
    isObject(slide) && text(slide.title) === title.trim() ? [index + 1] : [],
  )
  if (numbers.length === 1) return `Slide ${numbers[0]} · ${title.trim()}`
  if (numbers.length > 1) {
    return `Slide ${numbers.slice(0, -1).join(', ')} or ${numbers.at(-1)} · ${title.trim()}`
  }
  if (isObject(spec) && isObject(spec.safety) && text(spec.safety.title) === title.trim()) {
    return 'Safety slide'
  }
  if (/^Summary Table: Lesson \d+$/.test(title)) return 'Summary slide'
  return `The slide “${title.trim()}”`
}

/** A message that quotes no title, named after the page it was written on when that is known. */
const onSlide = (spec: unknown, place: BuilderPlace | null, words: string) =>
  place?.slide != null || (place && KIND_NAMES[place.kind])
    ? `${slideNamed('', spec, place)}: ${words}`
    : words

/**
 * Why quiz questions have no link (`lib/quizlinks.js`): the presentation has no slide in a question's
 * phase, listed by the question's ID, or the builder's quiz records do not have the question.
 */
function quizWithoutLinks(detail: string): string {
  const noSlide = [...detail.matchAll(/\bq0*(\d+)\b/g)].map(([, number]) => number)
  const noRecord = [
    ...detail.matchAll(/\bquestion (\d+) of the (\w+) phase has no registry record/g),
  ].map(([, number, phase]) => `${phases.get(phase!)?.label ?? phase} question ${number}`)
  const said = [
    ...(noSlide.length
      ? [
          `Quiz questions with no link in the presentation: ${noSlide.join(', ')}. No slide suits them.`,
        ]
      : []),
    ...(noRecord.length
      ? [
          `Quiz questions with no link because the quiz records are out of date: ${noRecord.join(', ')}. The slides are not the cause. Only ARES can update the records.`,
        ]
      : []),
  ]
  return said.join(' ') || 'Some quiz questions have no link in the presentation.'
}

type Said = { text: string; problem: string }
type Rule = [RegExp, (match: RegExpExecArray, spec: unknown, place: BuilderPlace | null) => Said]

// Each pattern is the start of one message in the builder; the `s` flag lets a quoted title hold a
// line break. Order does not matter: no two patterns match the same message. `problem` names the
// kind of problem without its numbers or quoted title, so the same problem on the same page is
// recognised after an edit changes either (`newBuilderErrors`).
const RULES: Rule[] = [
  [
    /^title too long for 2 lines at \d+pt: '(.*)'$/s,
    ([, title], spec, place) => ({
      text: `${slideNamed(title!, spec, place)}: The title is too long for two lines.`,
      problem: 'title',
    }),
  ],
  [
    /^slide '(.*)': content does not fit\b/s,
    ([, title], spec, place) => ({
      text: `${slideNamed(title!, spec, place)}: ${TOO_MUCH}`,
      problem: 'fit',
    }),
  ],
  [
    /^content does not fit\b/,
    (_, spec, place) => ({
      text:
        place?.kind === 'safety' || place?.kind === 'summary'
          ? onSlide(spec, place, TOO_MUCH)
          : `Safety or Summary slide: ${TOO_MUCH}`,
      problem: 'fit',
    }),
  ],
  [
    /^title slide: title, one-liner and phase list do not fit/,
    () => ({
      text: "Title slide: The title and one-liner don't fit. Shorten them.",
      problem: 'fit',
    }),
  ],
  [
    /^glance slide too tall\b/,
    () => ({ text: `At a glance (teacher slide): ${TOO_MUCH}`, problem: 'fit' }),
  ],
  [
    /^resources slide: the match notes do not fit/,
    () => ({
      text: "Resources (teacher slide): The notes on the resources don't fit. Shorten them.",
      problem: 'fit',
    }),
  ],
  [
    /^unit map: lesson titles do not fit/,
    () => ({ text: "Unit map: The lesson titles don't fit.", problem: 'titles' }),
  ],
  [/^unit map: content ends at\b/, () => ({ text: `Unit map: ${TOO_MUCH}`, problem: 'fit' })],
  [
    /^goals do not fit$/,
    () => ({ text: "Goals slide: The goals don't fit. Shorten them.", problem: 'goals' }),
  ],
  [
    /^key words do not fit$/,
    () => ({ text: "Goals slide: The key words don't fit. Shorten them.", problem: 'keywords' }),
  ],
  [
    /^key words set at \d+pt \(below \d+pt student minimum\)$/,
    () => ({
      text: 'Goals slide: The key words are smaller than students can easily read. Shorten them.',
      problem: 'small keywords',
    }),
  ],
  [
    /^slide minutes add up to (\d+), lesson is (\d+) minutes$/,
    ([, sum, lesson]) => ({
      text: `The slides' minutes add up to ${sum}, but the lesson is ${lesson} minutes. Make them match.`,
      problem: 'minutes',
    }),
  ],
  [
    /^glance rows add up to (\d+), lesson is (\d+) minutes$/,
    ([, sum, lesson]) => ({
      text: `At a glance: the rows' minutes add up to ${sum}, but the lesson is ${lesson} minutes.`,
      problem: 'glance minutes',
    }),
  ],
  [
    /^illustration '(.*)' has not been generated yet\b/,
    ([, id], spec, place) => ({
      text: onSlide(
        spec,
        place,
        `The picture “${id}” is missing. Ask an administrator to upload the files again.`,
      ),
      problem: `picture ${id}`,
    }),
  ],
  [new RegExp(`^${escapeRegExp(NO_PLAN_IDS)}$`), () => ({ text: NO_PLAN_IDS, problem: 'ids' })],
  [
    // build_deck.js `checkIds`: the plan's IDs, or the spec made for another lesson (issue 712).
    /^ID check failed: (.*)$/s,
    ([, detail]) => ({
      text: /spec was authored for|spec unitId/.test(detail!)
        ? 'This presentation was made for a different lesson. Upload the presentation made for this lesson.'
        : "The lesson plan's ARES IDs are not in the right form. Upload the newer version of the plan to build its presentation.",
      problem: 'ids',
    }),
  ],
  [
    /^quiz link row wider than the slide area$/,
    (_, spec, place) => ({
      text: onSlide(spec, place, 'A row of quiz links is wider than the slide.'),
      problem: 'quiz row',
    }),
  ],
  [
    /^resource row wider than the slide area$/,
    (_, spec, place) => ({
      text: onSlide(spec, place, 'A row of resource links is wider than the slide.'),
      problem: 'resource row',
    }),
  ],
  [
    // `lib/figures.js` keeps a label clear of the drawing's lines by moving or dropping it.
    /^figure: (\d+) label\(s\) moved clear of lines and other labels: (.*)$/s,
    ([, n, labels], spec, place) => ({
      text: onSlide(
        spec,
        place,
        n === '1'
          ? `The label ${labels} on the drawing was moved to keep it clear of lines. Check that it is still by the right part.`
          : `The labels ${labels} on the drawing were moved to keep them clear of lines. Check that they are still by the right parts.`,
      ),
      problem: 'labels moved',
    }),
  ],
  [
    /^figure: \d+ grid tick label\(s\) left out \(both sides obstructed\): (.*)$/s,
    ([, numbers], spec, place) => ({
      text: onSlide(
        spec,
        place,
        `There was no clear space on the drawing for these numbers on its axes, so they were left out: ${numbers}.`,
      ),
      problem: 'axis numbers left out',
    }),
  ],
  [
    /^figure: label '(.*)' crosses a line, shape or another label\b/s,
    ([, label], spec, place) => ({
      text: onSlide(
        spec,
        place,
        `The label “${label}” on the drawing crosses a line, and there is no clear space near it. Only ARES can change the drawing.`,
      ),
      problem: `label ${label}`,
    }),
  ],
  [
    /^unit map: (\d+) lessons drawn in (\d+) columns at \d+ pt$/,
    ([, lessons, columns]) => ({
      text: `Unit map: The ${lessons} lessons are in ${columns} columns of small text. Check that students can read them.`,
      problem: 'small unit map',
    }),
  ],
  [
    /^quiz questions with no slide in their phase \(no link placed\): (.*)$/s,
    ([, questions]) => ({
      text: quizWithoutLinks(questions!),
      problem: 'quiz questions',
    }),
  ],
  [
    /^goals caption does not fit$/,
    () => ({
      text: "Goals slide: The caption under the goals doesn't fit. Shorten it.",
      problem: 'goals caption',
    }),
  ],
  [
    /^CFU slide content ends at\b/,
    (_, spec, place) => ({ text: onSlide(spec, place, TOO_MUCH), problem: 'fit' }),
  ],
]

/** One builder message in plain words with its problem, or null when this table does not know it. */
function explain(message: string, spec: unknown, place: BuilderPlace | null): Said | null {
  for (const [pattern, say] of RULES) {
    const match = pattern.exec(message)
    if (match) return say(match, spec, place)
  }
  return null
}

/** One builder message in plain words, or null when this table does not know it. */
export function plainBuilderMessage(
  message: string,
  spec: unknown,
  place: BuilderPlace | null = null,
): string | null {
  return explain(message, spec, place)?.text ?? null
}

type Located = { message: string; place: BuilderPlace | null; page: number | null }

function located(messages: string[], pages: (number | null)[], slides: string[]): Located[] {
  return messages.map((message, index) => {
    const page = pages[index] ?? null
    return { message, page, place: builderPlace(slides, page) }
  })
}

const note =
  (spec: unknown) =>
  ({ message, place }: Located): BuilderNote => {
    const plain = plainBuilderMessage(message, spec, place)
    return plain === null ? { text: message, plain: false } : { text: plain, plain: true }
  }

/** Every error and warning of one build, for the deck `spec` it was built from. */
export function builderNotes(
  report: Pick<DeckBuildReport, 'errors' | 'warnings' | 'slides' | 'errorPages' | 'warningPages'>,
  spec: unknown,
): BuilderNotes {
  return {
    errors: located(report.errors, report.errorPages, report.slides).map(note(spec)),
    warnings: located(report.warnings, report.warningPages, report.slides).map(note(spec)),
  }
}

export const OTHER_NOTES = 'Other notes from the builder'

/**
 * The lines a refused save shows: the plain-words errors, then any the table does not know under
 * {@link OTHER_NOTES}.
 */
export function fitRefusalLines(errors: BuilderNote[]): string[] {
  const other = errors.filter(({ plain }) => !plain).map(({ text }) => text)
  return [
    ...errors.filter(({ plain }) => plain).map(({ text }) => text),
    ...(other.length ? [`${OTHER_NOTES}:`, ...other] : []),
  ]
}

/**
 * The problem one error describes: its page and kind of problem, without the numbers or slide title
 * the builder quotes, so editing the words of a slide that already overflowed is still the same
 * problem. A message the table does not know keeps its text, minus its slide's title.
 */
function problemOf({ message, page, place }: Located, spec: unknown): string {
  const known = explain(message, spec, place)
  if (known) return `${page ?? place?.kind ?? '?'}|${known.problem}`
  const slides = isObject(spec) && Array.isArray(spec.slides) ? spec.slides : []
  const slide = place?.slide == null ? undefined : slides[place.slide]
  const title = isObject(slide) ? text(slide.title) : ''
  return `${page ?? '?'}|${title ? message.split(title).join('\u0000') : message}`
}

type Build = {
  report: Pick<DeckBuildReport, 'errors' | 'slides' | 'errorPages'>
  spec: unknown
}

/**
 * The errors of `edited` whose problem `before` did not have, counting repeats, in plain words. A
 * save is refused only for those: a problem the version already had (a picture missing from the
 * server, a slide that already overflowed, a lesson length changed in the lesson plan) is not the
 * teacher's edit, and its download already fails.
 */
export function newBuilderErrors(edited: Build, before: Build): BuilderNote[] {
  const left = located(before.report.errors, before.report.errorPages, before.report.slides).map(
    (error) => problemOf(error, before.spec),
  )
  return located(edited.report.errors, edited.report.errorPages, edited.report.slides)
    .filter((error) => {
      const at = left.indexOf(problemOf(error, edited.spec))
      if (at < 0) return true
      left.splice(at, 1)
      return false
    })
    .map(note(edited.spec))
}

/**
 * What the builder says of slides whose minutes add up to `total` in a lesson of `lesson` minutes, for
 * the editor to show before a save (issue 1422): the running total as `text`, and `message`, null when
 * they match. `refusal` is why a save would be refused: null too when the saved version's `savedTotal` was already wrong, as then the
 * save is not ({@link newBuilderErrors}).
 */
export function minutesTotalCheck(
  total: number,
  savedTotal: number,
  lesson: number,
): { text: string; message: string | null; refusal: string | null } {
  const build = (sum: number): Build => ({
    // As build_deck.js writes it. `tests/unit/deckMinutes.spec.ts` compares the two.
    report: {
      errors: sum === lesson ? [] : [`slide minutes add up to ${sum}, lesson is ${lesson} minutes`],
      slides: [],
      errorPages: [],
    },
    spec: null,
  })
  const edited = build(total)
  return {
    text: `Slides: ${total} of ${lesson} minutes`,
    message: edited.report.errors.map((error) => plainBuilderMessage(error, null))[0] ?? null,
    refusal: newBuilderErrors(edited, build(savedTotal))[0]?.text ?? null,
  }
}

/**
 * The page of a built deck that shows one editor entry: the title slide for About this lesson
 * (`null`), otherwise the spec slide at `index`, found in the builder's own slide list (it holds
 * the hidden teacher slides and the Safety slide too). -1 when there is no such page.
 */
export function deckEntryPage(slides: string[], index: number | null): number {
  if (index === null) return slides.indexOf('title')
  const pages = slides.flatMap((kind, page) => (/^phase(:|$)/.test(kind) ? [page] : []))
  return pages[index] ?? -1
}
