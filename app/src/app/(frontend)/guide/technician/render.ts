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
 * id. Other headings get GitHub-style ids. A link to a section of Part 2 (not shown) becomes plain text,
 * so no link on the page goes nowhere; a link to a section that is in neither part is a mistake in
 * OPS.md and stops the script.
 */
import { createHash } from 'node:crypto'

import { micromark } from 'micromark'
import { gfmTable, gfmTableHtml } from 'micromark-extension-gfm-table'

const PART_1 = '# Part 1 — For the school technician'
const PART_2 = '# Part 2 —'

/**
 * The text between the Part 1 heading and the Part 2 heading. The page title replaces the heading.
 * Each must be a whole line outside a code block, so a command or comment that mentions either part
 * cannot cut the guide short.
 */
export function opsPart1(source: string): string {
  const lines = source.split('\n')
  let fenced = false
  let start = -1
  let end = -1
  for (const [i, line] of lines.entries()) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
    else if (!fenced && start < 0 && line === PART_1) start = i
    else if (!fenced && start >= 0 && line.startsWith(PART_2)) {
      end = i
      break
    }
  }
  if (start < 0 || end < 0) {
    throw new Error(
      `technicianGuide: docs/OPS.md has no "${PART_1}" heading followed by a "${PART_2}" heading.`,
    )
  }
  // The `---` rule that closes Part 1 separates the two parts; on the page it would end nothing.
  return lines
    .slice(start + 1, end)
    .join('\n')
    .replace(/\n---\s*$/, '\n')
}

/**
 * A fingerprint of OPS.md Part 1, kept in the generated module. Some edits leave the HTML as it was
 * (a link into Part 2 changing its target), so the freshness test compares this as well.
 */
export function opsPart1Fingerprint(source: string): string {
  return createHash('sha256').update(opsPart1(source)).digest('hex')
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

/** Markdown to HTML with escaped raw HTML, anchors turned into ids, and an id on every heading. */
function toHtml(markdown: string): { html: string; ids: Set<string> } {
  const ids = new Set<string>()
  let html = micromark(markdown, {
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
  return { html, ids }
}

export function renderTechnicianGuide(opsSource: string): string {
  const { html, ids } = toHtml(opsPart1(opsSource))
  const wholeManual = toHtml(opsSource).ids
  return html.replace(
    /<a href="#([^"]*)">([\s\S]*?)<\/a>/g,
    (link, target: string, text: string) => {
      const id = decodeURIComponent(target)
      if (ids.has(id)) return link
      if (wholeManual.has(id)) return text
      throw new Error(
        `technicianGuide: docs/OPS.md Part 1 links to "#${id}", which is no section of OPS.md. Fix the link.`,
      )
    },
  )
}
