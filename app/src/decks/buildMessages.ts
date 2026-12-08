/**
 * The deck builder's error and warning text (the vendored `build_deck.js` and its `lib/`) in short
 * words a teacher can act on, naming the slide (issue 656). A message this table does not know is
 * kept as the builder wrote it; the editor lists those under "Other notes from the builder".
 */
import { isObject } from '../ingest/resourceLinks'

/** One builder message: `plain` when it was put into plain words, otherwise the builder's text. */
export type BuilderNote = { text: string; plain: boolean }

export type BuilderNotes = { errors: BuilderNote[]; warnings: BuilderNote[] }

/** What the builder returns besides the file: the messages and its own slide list, in order. */
export type DeckBuildReport = { errors: string[]; warnings: string[]; slides: string[] }

const TOO_MUCH = "This slide's text doesn't fit, even at the smallest size. Shorten it."

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

/** The slide a heading belongs to, named as the editor's slide list names it. */
function slideNamed(title: string, spec: unknown): string {
  const slides = isObject(spec) && Array.isArray(spec.slides) ? spec.slides : []
  const index = slides.findIndex((slide) => isObject(slide) && text(slide.title) === title.trim())
  if (index >= 0) return `Slide ${index + 1} · ${title.trim()}`
  if (isObject(spec) && isObject(spec.safety) && text(spec.safety.title) === title.trim()) {
    return 'Safety slide'
  }
  if (/^Summary Table: Lesson \d+$/.test(title)) return 'Summary slide'
  return `The slide “${title.trim()}”`
}

type Rule = [RegExp, (match: RegExpExecArray, spec: unknown) => string]

// Each pattern is the start of one message in the builder; the `s` flag lets a quoted title hold a
// line break. Order does not matter: no two patterns match the same message.
const RULES: Rule[] = [
  [
    /^title too long for 2 lines at \d+pt: '(.*)'$/s,
    ([, title], spec) => `${slideNamed(title!, spec)}: The title is too long for two lines.`,
  ],
  [
    /^slide '(.*)': content does not fit\b/s,
    ([, title], spec) => `${slideNamed(title!, spec)}: ${TOO_MUCH}`,
  ],
  [/^content does not fit\b/, () => `Safety or Summary slide: ${TOO_MUCH}`],
  [
    /^title slide: title, one-liner and phase list do not fit/,
    () => "Title slide: The title and one-liner don't fit. Shorten them.",
  ],
  [/^glance slide too tall\b/, () => `At a glance (teacher slide): ${TOO_MUCH}`],
  [
    /^resources slide: the match notes do not fit/,
    () => "Resources (teacher slide): The notes on the resources don't fit. Shorten them.",
  ],
  [/^unit map: lesson titles do not fit/, () => "Unit map: The lesson titles don't fit."],
  [/^unit map: content ends at\b/, () => `Unit map: ${TOO_MUCH}`],
  [/^goals do not fit$/, () => "Goals slide: The goals don't fit. Shorten them."],
  [/^key words do not fit$/, () => "Goals slide: The key words don't fit. Shorten them."],
  [
    /^key words set at \d+pt \(below \d+pt student minimum\)$/,
    () => 'Goals slide: The key words are smaller than students can easily read. Shorten them.',
  ],
  [
    /^slide minutes add up to (\d+), lesson is (\d+) minutes$/,
    ([, sum, lesson]) =>
      `The slides' minutes add up to ${sum}, but the lesson is ${lesson} minutes. Make them match.`,
  ],
  [
    /^glance rows add up to (\d+), lesson is (\d+) minutes$/,
    ([, sum, lesson]) =>
      `At a glance: the rows' minutes add up to ${sum}, but the lesson is ${lesson} minutes.`,
  ],
  [
    /^illustration '(.*)' has not been generated yet\b/,
    ([, id]) =>
      `The picture “${id}” is missing. Ask an administrator to upload the ARES files again.`,
  ],
  [
    /^quiz link row wider than the slide area$/,
    () => 'A row of quiz links is wider than its slide.',
  ],
  [
    /^resource row wider than the slide area$/,
    () => 'A row of resource links is wider than its slide.',
  ],
]

/** One builder message in plain words, or null when this table does not know it. */
export function plainBuilderMessage(message: string, spec: unknown): string | null {
  for (const [pattern, say] of RULES) {
    const match = pattern.exec(message)
    if (match) return say(match, spec)
  }
  return null
}

const note =
  (spec: unknown) =>
  (message: string): BuilderNote => {
    const plain = plainBuilderMessage(message, spec)
    return plain === null ? { text: message, plain: false } : { text: plain, plain: true }
  }

/** Every error and warning of one build, for the deck `spec` it was built from. */
export function builderNotes(
  report: Pick<DeckBuildReport, 'errors' | 'warnings'>,
  spec: unknown,
): BuilderNotes {
  return { errors: report.errors.map(note(spec)), warnings: report.warnings.map(note(spec)) }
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
 * The errors of `edited` that `before` did not have, counting repeats. A save is refused only for
 * those: a problem the version already had (a picture missing from the server, a lesson length
 * changed in the lesson plan) is not the teacher's edit, and its download already fails.
 */
export function newBuilderErrors(edited: string[], before: string[]): string[] {
  const left = [...before]
  return edited.filter((message) => {
    const at = left.indexOf(message)
    if (at < 0) return true
    left.splice(at, 1)
    return false
  })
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
