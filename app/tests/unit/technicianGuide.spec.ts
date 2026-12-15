/**
 * The Technician guide page shows docs/OPS.md Part 1 from a checked-in, generated module (issue 867).
 *
 * ⚑ `docs/OPS.md` is outside the `app/` workspace. In the deps container it arrives as one read-only
 * bind mount from `scripts/in-deps.sh`, exactly as for `guideParity.spec.ts`. A missing file FAILS here
 * with a named error rather than skipping: a skipped freshness check would let the page drift silently.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

import { describe, expect, it } from 'vitest'

import { TECHNICIAN_GUIDE_HTML } from '@/app/(frontend)/guide/technician/content.generated'
import { opsPart1, renderTechnicianGuide } from '@/app/(frontend)/guide/technician/render'

const APP_DIR = join(__dirname, '..', '..')
const REPO_DIR = process.env.LESSON3_REPO_ROOT ?? join(APP_DIR, '..')
const OPS_MD = join(REPO_DIR, 'docs', 'OPS.md')

function readOps(): string {
  try {
    return readFileSync(OPS_MD, 'utf8')
  } catch {
    throw new Error(
      `technicianGuide: cannot read ${OPS_MD}. The docs/OPS.md bind mount from scripts/in-deps.sh is missing (do not "fix" this by skipping).`,
    )
  }
}

/** A minimal OPS.md around the given Part 1 body. */
const ops = (part1: string) =>
  `# Operations manual\n\nIntro.\n\n# Part 1 — For the school technician\n\n${part1}\n\n---\n\n# Part 2 — Technical reference (ARES operator)\n\nOperator only text.\n`

/** Every `id="…"` on the page. */
const ids = (html: string) => new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))

describe('the generated Technician guide matches docs/OPS.md Part 1', () => {
  const source = readOps()

  it('is up to date (otherwise run `npm run generate:technician-guide` in app/ and commit)', () => {
    const fresh = renderTechnicianGuide(source) === TECHNICIAN_GUIDE_HTML
    expect(
      fresh,
      'content.generated.ts is out of date with docs/OPS.md Part 1. Run `npm run generate:technician-guide` in app/ and commit the result.',
    ).toBe(true)
  })

  it('holds all of Part 1 and none of Part 2', () => {
    const part1Headings = [...opsPart1(source).matchAll(/^#{2,6} (.+)$/gm)].map((m) => m[1])
    expect(part1Headings.length).toBeGreaterThan(5)
    for (const heading of part1Headings) expect(TECHNICIAN_GUIDE_HTML).toContain(`>${heading}</h`)
    expect(TECHNICIAN_GUIDE_HTML).not.toContain('Technical reference (ARES operator)')
    expect(TECHNICIAN_GUIDE_HTML).not.toContain('For the school technician')
  })

  it('sends every link in the task table to a section on the page', () => {
    const table = TECHNICIAN_GUIDE_HTML.match(/<table>[\s\S]*?<\/table>/)?.[0] ?? ''
    expect(table).toContain('What you need to do')
    const targets = [...table.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])
    expect(targets.length).toBeGreaterThanOrEqual(8)
    const onPage = ids(TECHNICIAN_GUIDE_HTML)
    for (const target of targets) expect(onPage, `#${target}`).toContain(target)
  })

  it('has no in-page link that goes nowhere, and no id twice', () => {
    const all = [...TECHNICIAN_GUIDE_HTML.matchAll(/ id="([^"]+)"/g)].map((m) => m[1])
    expect(new Set(all).size).toBe(all.length)
    for (const [, target] of TECHNICIAN_GUIDE_HTML.matchAll(/href="#([^"]+)"/g)) {
      expect(all, `#${target}`).toContain(target)
    }
  })
})

describe('renderTechnicianGuide', () => {
  it('changes when Part 1 changes, and not when Part 2 does', () => {
    const base = renderTechnicianGuide(ops('Step one.'))
    expect(renderTechnicianGuide(ops('Step two.'))).not.toBe(base)
    expect(renderTechnicianGuide(ops('Step one.').replace('Operator only text.', 'Changed.'))).toBe(
      base,
    )
    expect(base).not.toContain('Operator only text')
    expect(base).not.toContain('<hr')
  })

  it('fails loudly when OPS.md has no Part 1 or Part 2 heading', () => {
    expect(() => renderTechnicianGuide('# Operations manual\n\nNo parts.')).toThrow(/Part 1/)
    expect(() => renderTechnicianGuide('# Part 1 — For the school technician\n\nNo end.')).toThrow(
      /Part 2/,
    )
  })

  it('gives a heading the id of the anchor under it, and other headings GitHub-style ids', () => {
    const html = renderTechnicianGuide(
      ops(
        [
          '| Task | Go to |',
          '| --- | --- |',
          '| Back up | [Back up](#routine-backup) |',
          '',
          '## Make a backup now',
          '<a id="routine-backup"></a>',
          '',
          'Text.',
          '',
          '### In the browser',
          '',
          '## Prepare a machine — for another school',
          '',
          '### In the browser',
          '',
          'More text.',
          '',
          '<a id="loose-anchor"></a>',
        ].join('\n'),
      ),
    )
    expect(html).toContain('<h2 id="routine-backup">Make a backup now</h2>')
    expect(html).toContain('<h3 id="in-the-browser">In the browser</h3>')
    expect(html).toContain('<h2 id="prepare-a-machine--for-another-school">')
    expect(html).toContain('<h3 id="in-the-browser-1">In the browser</h3>')
    expect(html).toContain('<a id="loose-anchor"></a>')
    expect(html).toContain('<td><a href="#routine-backup">Back up</a></td>')
    expect(html).not.toContain('&lt;a id=')
  })

  it('makes a heading id from its visible text only, as GitHub does', () => {
    for (const [heading, id] of [
      ['## Keep `.env` & the *keys* safe', 'keep-env--the-keys-safe'],
      ['## The <b>raw</b> part', 'the-brawb-part'],
      ['### A **bold** `code` heading', 'a-bold-code-heading'],
    ]) {
      expect(renderTechnicianGuide(ops(heading)), heading).toContain(` id="${id}">`)
    }
  })

  it('turns a link to a section that is not on the page into plain text', () => {
    const html = renderTechnicianGuide(ops('See [the operator steps](#only-in-part-2).'))
    expect(html).toContain('See the operator steps.')
    expect(html).not.toContain('only-in-part-2')
  })

  it('keeps raw HTML escaped, whatever its shape', () => {
    for (const raw of [
      '<script>alert(1)</script>',
      '<SCRIPT>alert(1)</SCRIPT >',
      '<img src=x onerror="alert(1)">',
      '<a id="x" onclick="alert(1)"></a>',
      '<a id="x"></a><script>alert(1)</script>',
      '<a id="X Y"></a>',
      '<A ID="x"></A>',
      '<div>block</div>',
      '<!-- comment -->',
      'Inline <b onmouseover="alert(1)">bold</b> text.',
    ]) {
      const html = renderTechnicianGuide(ops(raw))
      // Every tag left is one micromark writes itself: a paragraph around the escaped text.
      const tags = [...html.matchAll(/<\/?([^\s/>]*)/g)].map((m) => m[1])
      expect(tags, raw).toEqual(tags.filter((tag) => tag === 'p'))
      expect(html, raw).toContain('&lt;')
    }
  })

  it('drops unsafe link targets', () => {
    const html = renderTechnicianGuide(ops('[Click](javascript:alert(1))'))
    expect(html).not.toContain('javascript:')
  })

  it('keeps code blocks and tables', () => {
    const html = renderTechnicianGuide(
      ops(
        '```bash\ncd /srv/lesson3 && scripts/backup-db.sh\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
      ),
    )
    expect(html).toContain(
      '<pre><code class="language-bash">cd /srv/lesson3 &amp;&amp; scripts/backup-db.sh\n</code></pre>',
    )
    expect(html).toMatch(/<table>[\s\S]*<td>1<\/td>[\s\S]*<\/table>/)
  })
})
