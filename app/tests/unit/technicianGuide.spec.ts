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

import {
  TECHNICIAN_GUIDE_HTML,
  TECHNICIAN_GUIDE_SOURCE_SHA256,
} from '@/app/(frontend)/guide/technician/content.generated'
import {
  opsPart1,
  opsPart1Fingerprint,
  renderTechnicianGuide,
} from '@/app/(frontend)/guide/technician/render'
import { deriveBackupStatus } from '@/lib/backupStatus'
import { headingSlug } from '@/lib/headingSlug'

import { REPO_ROOT } from '../helpers/repoRoot'

const OPS_MD = join(REPO_ROOT, 'docs', 'OPS.md')

function readOps(): string {
  try {
    return readFileSync(OPS_MD, 'utf8')
  } catch {
    throw new Error(
      `technicianGuide: cannot read ${OPS_MD}. The docs/OPS.md bind mount from scripts/in-deps.sh is missing (do not "fix" this by skipping).`,
    )
  }
}

/** A minimal OPS.md around the given Part 1 body. Part 2 has two sections Part 1 may link to. */
const ops = (part1: string) =>
  `# Operations manual\n\nIntro.\n\n# Part 1 — For the school technician\n\n${part1}\n\n---\n\n# Part 2 — Technical reference (ARES operator)\n\nOperator only text.\n\n## Operator steps\n\n## Enable updates\n`

/** Every `id="…"` on the page. */
const ids = (html: string) => new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))

describe('the generated Technician guide matches docs/OPS.md Part 1', () => {
  const source = readOps()

  it('is up to date (otherwise run `npm run generate:technician-guide` in app/ and commit)', () => {
    // Both: some Part 1 edits leave the HTML as it was (a link into Part 2 changing its target).
    const fresh =
      opsPart1Fingerprint(source) === TECHNICIAN_GUIDE_SOURCE_SHA256 &&
      renderTechnicianGuide(source) === TECHNICIAN_GUIDE_HTML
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
    // Every link the Markdown table has, none turned into plain text on the way.
    const sourceTable = opsPart1(source).match(/^\|.*\|$(\n^\|.*\|$)*/m)?.[0] ?? ''
    expect(sourceTable).toContain('What you need to do')
    expect(targets).toEqual([...sourceTable.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]))
    expect(targets).toEqual([
      'set-up-a-new-school',
      'keep-an-offline-school-up-to-date',
      'update-content-manager',
      'school-setup-password-locked-recovery-key',
      'routine-backup',
      'check-a-backup',
      'recover-lost-data',
      'go-back-to-the-previous-version',
      'upgrading-an-older-backup-arrangement',
      'if-you-do-not-see-the-update-or-backup-buttons',
    ])
    const onPage = ids(TECHNICIAN_GUIDE_HTML)
    for (const target of targets) expect(onPage, `#${target}`).toContain(target)
  })

  it('gives technicians a reachable fallback when the browser update is missing', () => {
    const update = TECHNICIAN_GUIDE_HTML.split('<h2 id="update-content-manager">')[1]?.split(
      '<h2 ',
    )[0]
    expect(update).toContain('If <strong>Update Content Manager</strong> is missing from Manage')
    expect(update).toContain('LOCAL-SERVER-DEPLOYMENT.md#update-from-the-terminal"')
    expect(update).not.toContain('in Part 2')
  })

  // Issue 1236: the guide quotes the Backups page, so a change to either wording must reach both.
  it('explains every School recovery key message in the words Manage → Backups shows', () => {
    const settings = [
      { schoolRecipient: 'age1school', keyLockedAt: '2026-10-26T08:00:00Z' },
      { schoolRecipient: 'age1school' },
      {},
    ]
    const shown = settings.map((setting) => {
      const status = deriveBackupStatus({
        records: [],
        legacy: null,
        journal: null,
        settings: setting,
        now: new Date('2026-10-27T01:00:00Z'),
      })
      const key = status.statements.find(({ key }) => key === 'recoveryKey')!
      return key.value.map((part) => (typeof part === 'string' ? part : '…')).join('')
    })
    expect(new Set(shown).size).toBe(3)
    for (const words of shown)
      expect(TECHNICIAN_GUIDE_HTML).toContain(`<td><strong>${words}</strong></td>`)
  })

  // The status describes the server's current key, not the backup a technician picks.
  it('says an older backup may need another key, and that a backup needs its files folder', () => {
    const between = (start: string) =>
      TECHNICIAN_GUIDE_HTML.split(start)[1]!
        .split(/<h[23] /)[0]!
        .replace(/\s+/g, ' ')
    const keys = between('<h3 id="which-key-opens-a-backup">')
    expect(keys).toContain('What opens the new backups')
    expect(keys).toContain('It does not check the backups you already have.')
    expect(keys).toContain(
      'the same key and password open backups made with it before the setup date',
    )
    expect(keys).toContain('needs the earlier school key, or ARES')
    expect(keys).toContain('<code>files/</code> folder')
    expect(keys).toContain('href="#restore-from-the-terminal"')
    for (const id of ['restore-in-the-browser', 'restore-from-the-terminal']) {
      const steps = between(`<h3 id="${id}">`)
      expect(steps, id).toContain('href="#which-key-opens-a-backup"')
      expect(steps, id).toContain('<code>files/</code> folder')
    }
  })

  it('says what Manage shows with and without browser control', () => {
    const section = TECHNICIAN_GUIDE_HTML.split(
      '<h2 id="if-you-do-not-see-the-update-or-backup-buttons">',
    )[1]?.split('<h2 ')[0]
    for (const words of [
      'UPDATE_BROWSER_CONTROL',
      'BACKUP_BROWSER_CONTROL',
      'Set up backups',
      'Back up now',
      'Back up to USB',
    ])
      expect(section).toContain(words)
  })

  it('says where to find each document it names', () => {
    const text = TECHNICIAN_GUIDE_HTML.replace(/ href="[^"]*"/g, '').replace(/\s+/g, ' ')
    const names = [...text.matchAll(/\b(?:OPS|DEPLOYMENT)\.md\b/g)].map(({ index }) => index)
    expect(names.length).toBeGreaterThan(3)
    for (const at of names) {
      const after = text.slice(at, at + 60)
      expect(after).toMatch(/^\w+\.md<\/strong>,? in the installation folder/)
    }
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

  it('fingerprints Part 1 alone, including edits the HTML does not show', () => {
    const before = ops('See [the steps](#operator-steps).')
    const after = ops('See [the steps](#enable-updates).')
    expect(renderTechnicianGuide(after)).toBe(renderTechnicianGuide(before))
    expect(opsPart1Fingerprint(after)).not.toBe(opsPart1Fingerprint(before))
    expect(opsPart1Fingerprint(before.replace('Operator only text.', 'Changed.'))).toBe(
      opsPart1Fingerprint(before),
    )
  })

  it('ends Part 1 only at the Part 2 heading, not at a mention of it', () => {
    for (const mention of [
      '```bash\n# Part 2 — Technical reference\necho hi\n```',
      '~~~\n# Part 2 — Technical reference\n~~~',
      '1. Run this:\n\n   ```bash\n# Part 2 — Technical reference\n   ```',
      'Part 2 is for ARES: # Part 2 — Technical reference',
      '## Part 2 — notes for the technician',
    ]) {
      const html = renderTechnicianGuide(ops(`Before.\n\n${mention}\n\nAfter the mention.`))
      expect(html, mention).toContain('After the mention.')
      expect(html, mention).not.toContain('Operator only text')
    }
  })

  it('starts Part 1 only at its heading, not at a mention of it in a code block', () => {
    const source = ops('Body.').replace(
      'Intro.',
      'Intro.\n\n```\n# Part 1 — For the school technician\n```\n\nIntro only.',
    )
    expect(renderTechnicianGuide(source)).not.toContain('Intro only.')
    expect(renderTechnicianGuide(source)).toContain('Body.')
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

  it('gives an "Update <name>" heading the id the app links to, whatever the name is', () => {
    for (const [name, id] of [
      ['Content Manager', 'update-content-manager'],
      ["Teachers' Library", 'update-teachers-library'],
      ['Teachers’ Library', 'update-teachers-library'],
      ['Plans & Lessons', 'update-plans--lessons'],
      ['Plan-Share 2.0', 'update-plan-share-20'],
      ['Élimu: Walimu!', 'update-élimu-walimu'],
    ]) {
      const html = renderTechnicianGuide(ops(`## Update ${name}`))
      expect(headingSlug(`Update ${name}`), name).toBe(id)
      expect(html, name).toContain(`<h2 id="${id}">`)
    }
  })

  it('turns a link to a section of Part 2 into plain text', () => {
    const html = renderTechnicianGuide(ops('See [the operator steps](#operator-steps).'))
    expect(html).toContain('See the operator steps.')
    expect(html).not.toContain('operator-steps')
  })

  it('fails loudly on a link to a section that is in neither part', () => {
    for (const typo of ['#recover-lost-dat', '#operator-step', '#Operator-steps', '#']) {
      expect(
        () => renderTechnicianGuide(ops(`| Task | Go to |\n| --- | --- |\n| X | [X](${typo}) |`)),
        typo,
      ).toThrow(/no section of OPS\.md/)
    }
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
