/**
 * Lesson3-owned parenthesized-URL renderer.
 *
 * The pinned ARES generator remains byte-pristine. Immediately before generation, only linkable
 * prose strings containing `(http://…)` or `(https://…)` are replaced with the Paragraph[] shape
 * its existing `cell()` primitive already accepts. Strings with no recognized link are returned by
 * reference and continue through the exact pristine formatting path, preserving existing output.
 */
import { createRequire } from 'node:module'

import type { IRunOptions, Paragraph as DocxParagraph } from 'docx'

import type { AresDataObject } from './index'
import {
  tokenizeParenthesizedUrls,
  hasParenthesizedUrl,
  type LinkToken,
} from '../lib/proseLinkTokens'

export { tokenizeParenthesizedUrls } from '../lib/proseLinkTokens'

// The pristine generator is CommonJS and its Packer must see objects created by the SAME docx
// module instance. Importing docx through this file's ESM path produces hyperlink objects that look
// correct but are not collected into the CommonJS Packer's relationship table.
const require = createRequire(import.meta.url)
const { AlignmentType, ExternalHyperlink, Paragraph, TextRun } =
  require('docx') as typeof import('docx')

const { pieces } = require('./vendor/lib/notation.js') as { pieces: (text: string) => unknown }

const FONT = 'Arial'
const SIZE = 18
const LINK_COLOUR = '2E75B6'

type Doc = Record<string, unknown>

const record = (value: unknown): Doc =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Doc) : {}

const textOptions = (text: string, bold: boolean): IRunOptions => ({
  text,
  font: FONT,
  size: SIZE,
  bold,
  color: '000000',
})

/**
 * An address in the runs it is printed in, so that readers see it as it is. Upstream's notation pass
 * lowers the "axis" of `?x_axis=4`, raises the "2" of `^(2)`, and prints `₂` as a small 2 (`officeXml`
 * in vendor/lib/notation.js). It reads one run at a time, so in an address it would change, a run ends after
 * each `_` and `^`. A raised or lowered character has no such cut, so it is printed in the coded form
 * (`%E2%82%82`) that opens the same page.
 */
const literalUrlRuns = (url: string): string[] =>
  pieces(url)
    ? [...url]
        .map((char) => (pieces(char) ? encodeURIComponent(char) : char))
        .join('')
        .split(/(?<=[_^])/)
    : [url]

/** A line of plain text in the runs that keep each address in it as it is: one run if none would change. */
export function literalUrlTextRuns(line: string): string[] {
  const runs = ['']
  for (const token of tokenizeParenthesizedUrls(line)) {
    const [start, ...rest] = token.kind === 'link' ? literalUrlRuns(token.url) : [token.text]
    runs[runs.length - 1] += start
    runs.push(...rest)
  }
  return runs
}

const childrenFor = (text: string, bold: boolean) =>
  tokenizeParenthesizedUrls(text).map((token) =>
    token.kind === 'text'
      ? new TextRun(textOptions(token.text, bold))
      : new ExternalHyperlink({
          link: token.url,
          children: literalUrlRuns(token.url).map(
            (part) =>
              new TextRun({
                ...textOptions(part, bold),
                color: LINK_COLOUR,
                underline: { type: 'single', color: LINK_COLOUR },
              }),
          ),
        }),
  )

type LinkedTextOptions = {
  bold?: boolean
  /** Keep with the next paragraph, where upstream's own call to `cell()` does. */
  keepNext?: boolean
}

/** Match the pristine cell() paragraph/bullet geometry for the exceptional linked line. */
function linkedParagraph(
  line: string,
  { bold = false, keepNext = false }: LinkedTextOptions,
): DocxParagraph {
  const isBullet = line.startsWith('• ') || line.startsWith('- ')
  const content = isBullet ? line.slice(2) : line
  return new Paragraph({
    alignment: AlignmentType.LEFT,
    keepNext,
    widowControl: true,
    ...(isBullet
      ? { spacing: { after: 30, before: 0 }, indent: { left: 360, hanging: 180 } }
      : { spacing: { after: 40, before: 0 }, keepLines: false }),
    children: [
      ...(isBullet ? [new TextRun(textOptions('\u2013  ', bold))] : []),
      ...childrenFor(content, bold),
    ],
  })
}

/**
 * Preserve ordinary strings exactly; only a string with a recognized token changes shape.
 *
 * ⚑ The paragraphs still read as their text. Upstream measures `String(field)` to decide whether a table
 * row may break over two pages and where a phase's links go, so without `toString` a long linked field
 * would count as one short line.
 *
 * A maths line such as `|x| = 3` needs two answers from that text. `richCell` and `stripTables` must not
 * find a line that starts with a pipe, or they drop the paragraphs with their link. The teacher key must
 * find one, because upstream puts such a question above its answer. The first two split at `\n` only, while
 * the teacher key's `/^\s*\|/m` also starts a line after U+2028. The text is measured, never printed, so
 * the first three characters of the line make room for that, and its length stays the same.
 */
export function linkifyProse(value: unknown, options: LinkedTextOptions = {}): unknown {
  if (typeof value !== 'string' || !hasParenthesizedUrl(value)) return value
  const text = value
    .split('\n')
    .map((line) => (line.trim().startsWith('|') ? `x\u2028|${line.slice(3)}` : line))
    .join('\n')
  return Object.assign(
    value.split('\n').map((line) => linkedParagraph(line, options)),
    { toString: () => text },
  )
}

/**
 * Upstream's own definition of a table (`isPipeRow` / `richCell` / `stripTables` in vendor/lib/docx_kit.js):
 * TWO OR MORE consecutive lines whose trimmed text begins with `|`. A lone pipe line is maths (`|x| = 3`)
 * and prints as ordinary text, so it must NOT suppress linkification. Kept identical on purpose — if the two
 * ever disagree, a field is either linkified when upstream would have rendered a table, or left alone when
 * it would not.
 */
const hasPipeTable = (value: string): boolean => {
  let run = 0
  for (const line of value.split('\n')) {
    run = line.trim().startsWith('|') ? run + 1 : 0
    if (run >= 2) return true
  }
  return false
}

/**
 * `linkifyProse` for the fields upstream renders through `richCell` — the ONLY fields in which a Markdown
 * table becomes a table (SPEC §4):
 *   - Final Explanation `instructions`, `sections[].prompt` and `sections[].exemplar`;
 *   - lesson `overview`, and the four framework fields in `FRAMEWORK_PROSE`.
 * Keep this list, the call sites below, `lessonSequenceProseHyperlinkTargets`, and the guard in
 * `tests/unit/vendorProvenance.spec.ts` (which pins upstream's `richCell`/`stripTables` call sites) in step.
 * (Upstream prints a framework-column table full-width in its own row under the phase, with a
 * "(table below)" pointer left in the cell; the rule here is the same for every table-capable field.)
 *
 * `richCell` parses a Markdown table out of a STRING; handed the
 * `Paragraph[]` that `linkifyProse` produces it sees no pipes at all and prints the table as raw
 * `| a | b |` text — in the student document and the teacher key alike. So a field that contains a table
 * is returned untouched and the table wins.
 *
 * ⚑ Deliberate trade-off: in such a field a `(https://…)` stays VISIBLE text, not a clickable link. The
 * address still prints (printed copies lose hyperlinks anyway), and the alternative — rendering tables
 * ourselves — would mean editing byte-pristine vendored code. A field with no table is linkified exactly
 * as before, as is every other prose field.
 */
function linkifyTableCapableProse(value: unknown, options: LinkedTextOptions = {}): unknown {
  if (typeof value === 'string' && hasPipeTable(value)) return value
  return linkifyProse(value, options)
}

const linkifyKeys = (
  value: unknown,
  keys: readonly string[],
  linkify: (field: unknown) => unknown = linkifyProse,
): Doc => {
  const source = record(value)
  const output = { ...source }
  for (const key of keys) output[key] = linkify(source[key])
  return output
}

const UNIT_PROSE = [
  'content',
  'learningOutcomes',
  'coreCompetencies',
  'values',
  'sep',
  'pcis',
  'careers',
  'focus',
  'drivingQuestion',
  'phenomenon',
  'supportingPhenomena',
  'storylineThread',
] as const

const SLO_PROSE = [
  'purpose',
  'knowledge',
  'skills',
  'attitudes',
  'keyInquiry',
  'purposeInStoryline',
  'safetyNotes',
] as const

const FRAMEWORK_PROSE = [
  'learnerExperience',
  'teacherMoves',
  'sensemakingStrategy',
  'formativeAssessment',
] as const

const SUMMARY_PROMPT_PROSE = ['observed', 'learned', 'explained'] as const

const linkifyKeepingNext = (value: unknown) => linkifyProse(value, { keepNext: true })

const hyperlinkTargetsIn = (value: unknown): string[] =>
  typeof value === 'string'
    ? tokenizeParenthesizedUrls(value)
        .filter((token): token is Extract<LinkToken, { kind: 'link' }> => token.kind === 'link')
        .map((token) => token.url)
    : []

/** `hyperlinkTargetsIn` for a table-capable field: a field holding a table is not linkified (see
 *  `linkifyTableCapableProse`), so it contributes NO expected hyperlinks. */
const hyperlinkTargetsInTableCapable = (value: unknown): string[] =>
  typeof value === 'string' && hasPipeTable(value) ? [] : hyperlinkTargetsIn(value)

const hyperlinkTargetsInKeys = (
  value: unknown,
  keys: readonly string[],
  targetsIn: (field: unknown) => string[] = hyperlinkTargetsIn,
): string[] => {
  const source = record(value)
  return keys.flatMap((key) => targetsIn(source[key]))
}

/**
 * Expected explicit hyperlinks for the Lesson Sequence package comparison.
 *
 * Keep this field walk paired with the Lesson Sequence half of `withParenthesizedProseLinks`. The
 * fidelity gate compares this list to actual DOCX relationships, so adding a field on only one side
 * fails closed instead of silently relaxing the approved-oracle comparison.
 */
export function lessonSequenceProseHyperlinkTargets(data: AresDataObject): string[] {
  const targets = hyperlinkTargetsInKeys(data.UNIT, UNIT_PROSE)
  for (const value of data.LESSONS) {
    const lesson = record(value)
    targets.push(...hyperlinkTargetsInTableCapable(lesson.overview))
    targets.push(...hyperlinkTargetsInKeys(lesson.slo, SLO_PROSE))
    if (Array.isArray(lesson.framework)) {
      for (const phase of lesson.framework) {
        targets.push(
          ...hyperlinkTargetsInKeys(phase, FRAMEWORK_PROSE, hyperlinkTargetsInTableCapable),
        )
      }
    }
    targets.push(...hyperlinkTargetsIn(lesson.teacherReflection))
    targets.push(...hyperlinkTargetsInKeys(lesson.summaryTablePrompt, SUMMARY_PROMPT_PROSE))
  }
  return targets.sort()
}

/**
 * Transform only fields that the editor marks linkable and the pristine generator hands to cell().
 * Titles are intentionally absent: ARES interpolates them into headings, so the POC does not offer
 * its Insert link control there either. `mode` is the Final Explanation being built: only the student
 * document keeps a question with the writing space below it.
 */
export function withParenthesizedProseLinks(
  data: AresDataObject,
  mode: 'student' | 'teacher' = 'student',
): AresDataObject {
  const lessons = Array.isArray(data.LESSONS)
    ? data.LESSONS.map((value) => {
        const lesson = record(value)
        return {
          ...lesson,
          slo: linkifyKeys(lesson.slo, SLO_PROSE),
          overview: linkifyTableCapableProse(lesson.overview),
          framework: Array.isArray(lesson.framework)
            ? lesson.framework.map((phase) =>
                linkifyKeys(phase, FRAMEWORK_PROSE, linkifyTableCapableProse),
              )
            : lesson.framework,
          teacherReflection: linkifyProse(lesson.teacherReflection),
          // Upstream keeps the three rows of this table together.
          summaryTablePrompt: {
            ...linkifyKeys(lesson.summaryTablePrompt, ['observed', 'learned'], linkifyKeepingNext),
            explained: linkifyProse(record(lesson.summaryTablePrompt).explained),
          },
        }
      })
    : data.LESSONS

  const finalExplanation = data.FINAL_EXPLANATION
    ? (() => {
        const fe = record(data.FINAL_EXPLANATION)
        return {
          ...fe,
          instructions: linkifyTableCapableProse(fe.instructions),
          sections: Array.isArray(fe.sections)
            ? fe.sections.map((value) => {
                const section = record(value)
                return {
                  ...section,
                  prompt: linkifyTableCapableProse(section.prompt, {
                    bold: true,
                    keepNext: mode === 'student',
                  }),
                  exemplar: linkifyTableCapableProse(section.exemplar),
                }
              })
            : fe.sections,
        }
      })()
    : undefined

  const summaryTable = data.SUMMARY_TABLE
    ? (() => {
        const table = record(data.SUMMARY_TABLE)
        return {
          ...table,
          lessons: Array.isArray(table.lessons)
            ? table.lessons.map((lesson, index, { length }) =>
                linkifyKeys(
                  lesson,
                  SUMMARY_PROMPT_PROSE,
                  // Upstream never leaves the last row alone on a page.
                  index === length - 2 ? linkifyKeepingNext : linkifyProse,
                ),
              )
            : table.lessons,
        }
      })()
    : undefined

  return {
    ...data,
    UNIT: linkifyKeys(data.UNIT, UNIT_PROSE),
    LESSONS: lessons,
    FINAL_EXPLANATION: finalExplanation,
    SUMMARY_TABLE: summaryTable,
  }
}
