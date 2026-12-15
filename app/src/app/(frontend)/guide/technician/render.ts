/**
 * Turns Part 1 of `docs/OPS.md` into the HTML of the Technician guide page (issue 867).
 *
 * ⚑ ONE TEXT. OPS.md Part 1 is the only source. The Docker build context is `app/`, so the page cannot
 * read `docs/OPS.md` at build or run time; `npm run generate:technician-guide` writes the result to
 * `content.generated.ts`, and `tests/unit/technicianGuide.spec.ts` fails when that file is out of date.
 * This module and micromark are therefore needed only by the script and the test, never by the page.
 *
 * Raw HTML in the Markdown stays escaped (micromark's default). The one exception is the
 * `<a id="…"></a>` anchor OPS.md puts under a heading so its links keep working: the heading takes that
 * id. Other headings get GitHub-style ids. A link to an id that is not on the page (Part 2 is not shown)
 * becomes plain text, so no link on the page goes nowhere.
 */
import { micromark } from 'micromark'
import { gfmTable, gfmTableHtml } from 'micromark-extension-gfm-table'

const PART_1 = '# Part 1 — For the school technician'
const PART_2 = '# Part 2 —'

/** The text between the Part 1 heading and the Part 2 heading. The page title replaces the heading. */
export function opsPart1(source: string): string {
  const start = source.indexOf(PART_1)
  const end = source.indexOf(PART_2)
  if (start < 0 || end <= start) {
    throw new Error(
      `technicianGuide: docs/OPS.md has no "${PART_1}" section ending before "${PART_2}".`,
    )
  }
  // The `---` rule that closes Part 1 separates the two parts; on the page it would end nothing.
  return source.slice(start + PART_1.length, end).replace(/\n---\s*$/, '\n')
}

/** micromark's escaped form of an OPS.md anchor paragraph: `<a id="…"></a>` alone on its line. */
const ESCAPED_ANCHOR = '<p>&lt;a id=&quot;([a-z0-9-]+)&quot;&gt;&lt;/a&gt;</p>'

/**
 * The visible text of a heading's HTML: tags and character references left out. A walk over the
 * characters, not a `replace` of `<…>`: one pass of such a pattern can leave a new tag behind (CodeQL's
 * "incomplete multi-character sanitization"). The slug keeps only letters, digits, `_`, spaces and
 * hyphens in any case, so an id can never hold markup.
 */
function visibleText(html: string): string {
  let text = ''
  let skipUntil = ''
  for (const ch of html) {
    if (skipUntil) {
      if (ch === skipUntil) skipUntil = ''
    } else if (ch === '<') skipUntil = '>'
    else if (ch === '&') skipUntil = ';'
    else text += ch
  }
  return text
}

/** GitHub's heading slug: lower case, punctuation dropped, each space a hyphen. */
function slug(innerHtml: string): string {
  return visibleText(innerHtml)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-')
}

export function renderTechnicianGuide(opsSource: string): string {
  const ids = new Set<string>()
  let html = micromark(opsPart1(opsSource), {
    extensions: [gfmTable()],
    htmlExtensions: [gfmTableHtml()],
  })
  // A heading followed by its anchor takes the anchor's id, so a jump lands on the heading.
  html = html.replace(
    new RegExp(`<h([2-6])>([^\\n]*)</h\\1>\\n${ESCAPED_ANCHOR}`, 'g'),
    (_, level: string, inner: string, id: string) => {
      ids.add(id)
      return `<h${level} id="${id}">${inner}</h${level}>`
    },
  )
  html = html.replace(new RegExp(ESCAPED_ANCHOR, 'g'), (_, id: string) => {
    ids.add(id)
    return `<a id="${id}"></a>`
  })
  html = html.replace(/<h([2-6])>([^\n]*)<\/h\1>/g, (_, level: string, inner: string) => {
    const base = slug(inner)
    let id = base
    for (let n = 1; ids.has(id); n++) id = `${base}-${n}`
    ids.add(id)
    return `<h${level} id="${id}">${inner}</h${level}>`
  })
  return html.replace(/<a href="#([^"]*)">([\s\S]*?)<\/a>/g, (link, id: string, text: string) =>
    ids.has(decodeURIComponent(id)) ? link : text,
  )
}
