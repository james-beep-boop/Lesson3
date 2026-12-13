/**
 * Shared DOCX content-diff helpers for the fidelity gates.
 *
 * Diff method: DOCX → HTML via mammoth (the sanctioned DOCX→text tool) → DOM via jsdom →
 * ordered list of block texts (paragraphs + table cells). We compare CONTENT, not byte/zip
 * identity (styling/metadata legitimately differ). Current gates compare resource paragraphs in
 * full; the optional legacy column-strip parameter remains only for historical oracle tooling.
 */
import { createRequire } from 'node:module'

import mammoth from 'mammoth'
import { JSDOM } from 'jsdom'
import JSZip from 'jszip'

import type { AresDataObject } from '../../src/generator/index'
import { lessonSequenceProseHyperlinkTargets } from '../../src/generator/proseLinks'

const nodeRequire = createRequire(import.meta.url)
const { attribution } = nodeRequire('../../src/generator/vendor/lib/attribution.js') as {
  attribution: () => {
    license: { full_name?: string; url: string; name?: string }
    organisations: { name: string; url: string }[]
    header: { text: string }[]
    footer: string
    footerLinks: string
  }
}

/**
 * The ONLY text the comparison removes from upstream's oracle before diffing — documented exceptions,
 * each with a reason, so "matches upstream" never means "matches except whatever we stopped looking at".
 *
 * `Related topic: not an exact match for this lesson.` is printed under a link upstream's independent
 * judge rated "partial". That rating lives in upstream's pipeline diagnostics, outside the contract JSON,
 * so it cannot be reproduced from an imported bundle. Resource titles, sources, search links and every
 * hyperlink target are still compared. The count removed is printed on every run.
 */
const ORACLE_ONLY_NOTE = 'Related topic: not an exact match for this lesson.'

function withoutOracleOnlyNotes(blocks: string[]): { blocks: string[]; removed: number } {
  let removed = 0
  const out = blocks.map((block) => {
    const parts = block.split(ORACLE_ONLY_NOTE)
    removed += parts.length - 1
    return parts.join('')
  })
  return { blocks: out, removed }
}

/**
 * The hyperlinks the attribution block must emit in a Lesson Sequence, derived from the CONFIG (not from
 * the generated document). Names and visible URLs link throughout the full block. The footer links
 * only the first mention of each target when configured for first mentions, once per lesson.
 */
function expectedAttributionHyperlinks(lessonCount: number): string[] {
  const a = attribution()
  const targets = new Map<string, string>()
  for (const name of [a.license.full_name, a.license.url, a.license.name]) {
    if (name) targets.set(name, a.license.url)
  }
  for (const { name, url } of a.organisations) {
    targets.set(name, url)
    targets.set(url, url)
  }
  const names = [...targets.keys()].sort((x, y) => y.length - x.length)
  const rx = new RegExp(names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
  const header = a.header.flatMap(({ text }) => text.match(rx) ?? [])
  const footer = a.footer.match(rx) ?? []
  const footerLinks = a.footerLinks === 'first_mention' ? [...new Set(footer)] : footer
  return [...header, ...Array.from({ length: lessonCount }).flatMap(() => footerLinks)].map(
    (name) => targets.get(name)!,
  )
}

export const norm = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Remove the Resource column from every Section-C table (matched by its 'Resource' header). */
export function stripResourceColumns(doc: Document): number {
  let removed = 0
  for (const table of Array.from(doc.querySelectorAll('table'))) {
    if (!/LESSON IMPLEMENTATION FRAMEWORK/i.test(table.textContent ?? '')) continue
    const rows = Array.from(table.querySelectorAll('tr'))
    let resIdx = -1
    let headerLen = -1
    for (const tr of rows) {
      const cells = Array.from(tr.children)
      const idx = cells.findIndex((c) => norm(c.textContent ?? '') === 'Resource')
      if (idx !== -1) {
        resIdx = idx
        headerLen = cells.length
        break
      }
    }
    if (resIdx === -1) continue
    for (const tr of rows) {
      const cells = Array.from(tr.children)
      if (cells.length === headerLen) {
        cells[resIdx].remove()
        removed++
      }
    }
  }
  return removed
}

/** Ordered list of block texts: top-level paragraphs and table cells, in document order. */
export function blocks(doc: Document): string[] {
  const out: string[] = []
  for (const node of Array.from(doc.body.children)) {
    if (node.tagName === 'TABLE') {
      for (const td of Array.from(node.querySelectorAll('td'))) {
        const t = norm(td.textContent ?? '')
        if (t) out.push(t)
      }
    } else {
      const t = norm(node.textContent ?? '')
      if (t) out.push(t)
    }
  }
  return out
}

export async function toBlocks(buf: Buffer, stripResources: boolean): Promise<string[]> {
  const { value: html } = await mammoth.convertToHtml({ buffer: buf })
  const doc = new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document
  if (stripResources) stripResourceColumns(doc)
  return blocks(doc)
}

export interface DiffResult {
  match: boolean
  genLen: number
  approvedLen: number
  firstDiff?: { index: number; generated?: string; approved?: string }
}

export function diffBlocks(gen: string[], approved: string[]): DiffResult {
  const n = Math.max(gen.length, approved.length)
  for (let i = 0; i < n; i++) {
    if (gen[i] !== approved[i]) {
      return {
        match: false,
        genLen: gen.length,
        approvedLen: approved.length,
        firstDiff: { index: i, generated: gen[i], approved: approved[i] },
      }
    }
  }
  return { match: true, genLen: gen.length, approvedLen: approved.length }
}

/** Compare a generated DOCX against an approved one, logging the verdict. Returns pass/fail. */
export async function compareDoc(
  label: string,
  generated: Buffer | null,
  approvedBuf: Buffer,
  stripResources: boolean,
): Promise<boolean> {
  console.log(`\n── ${label} ${'─'.repeat(Math.max(0, 40 - label.length))}`)
  if (!generated) {
    console.log('  ✗ generator produced no buffer (data section missing?)')
    return false
  }
  const [gen, approvedRaw] = await Promise.all([
    toBlocks(generated, stripResources),
    toBlocks(approvedBuf, stripResources),
  ])
  const { blocks: approved, removed } = withoutOracleOnlyNotes(approvedRaw)
  if (removed > 0) {
    console.log(
      `  ⓘ excluded ${removed} oracle-only "Related topic" partial-match note(s) (judge data is outside the JSON)`,
    )
  }
  const r = diffBlocks(gen, approved)
  console.log(
    `  generated bytes: ${generated.length}  | blocks gen=${r.genLen} approved=${r.approvedLen}`,
  )
  if (r.match) {
    console.log(
      `  ✓ CONTENT IDENTICAL${stripResources ? ' (Resource column excluded)' : ''} — ${r.genLen} blocks`,
    )
    return true
  }
  const d = r.firstDiff!
  console.log(`  ✗ MISMATCH at block #${d.index}:`)
  console.log(`      generated: ${JSON.stringify(d.generated)?.slice(0, 300)}`)
  console.log(`      approved : ${JSON.stringify(d.approved)?.slice(0, 300)}`)
  return false
}

type LessonWithResources = {
  framework?: Array<{ phase?: string }>
  resourceLinks?: Record<
    string,
    {
      video?: { direct_url?: string; exact_search_url?: string; search_url?: string } | null
      reading?: { direct_url?: string; exact_search_url?: string; search_url?: string } | null
      fallback_search_url?: string
    }
  >
}

const PHASE_KEY: Record<string, string> = {
  'Predict Phase': 'predict',
  'Observe Phase': 'observe',
  'Explain Phase': 'explain',
  'Driving Question Board (DQB) Creation': 'dqb',
  'Model Building Phase': 'model',
}

async function packageXml(buffer: Buffer): Promise<{ document: string; relationships: string }> {
  const zip = await JSZip.loadAsync(buffer)
  const document = await zip.file('word/document.xml')?.async('string')
  const relationships = await zip.file('word/_rels/document.xml.rels')?.async('string')
  if (!document || !relationships) throw new Error('DOCX is missing document XML or relationships')
  return { document, relationships }
}

function implementationTables(xml: string): string[] {
  return [...xml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>/g)]
    .map((match) => match[0])
    .filter((table) => table.includes('LESSON IMPLEMENTATION FRAMEWORK'))
}

function tableWidths(table: string): number[] {
  const grid = /<w:tblGrid>([\s\S]*?)<\/w:tblGrid>/.exec(table)?.[1] ?? ''
  return [...grid.matchAll(/<w:gridCol[^>]*w:w="(\d+)"[^>]*\/?\s*>/g)].map((match) =>
    Number(match[1]),
  )
}

function tableFills(table: string): string[] {
  return [...table.matchAll(/<w:shd[^>]*w:fill="([A-Fa-f0-9]+)"[^>]*\/?\s*>/g)].map((match) =>
    match[1]!.toUpperCase(),
  )
}

function hyperlinkTargets(relsXml: string): string[] {
  const doc = new JSDOM(relsXml, { contentType: 'text/xml' }).window.document
  return Array.from(doc.getElementsByTagName('Relationship'))
    .filter((node) => node.getAttribute('Type')?.endsWith('/hyperlink'))
    .map((node) => node.getAttribute('Target') ?? '')
    .sort()
}

function expectedResourceHyperlinks(lessons: LessonWithResources[]): string[] {
  const targets: string[] = []
  for (const lesson of lessons) {
    for (const row of lesson.framework ?? []) {
      const phase = lesson.resourceLinks?.[PHASE_KEY[row.phase ?? ''] ?? 'observe']
      if (!phase) continue
      for (const resource of [phase.video, phase.reading]) {
        if (resource) {
          targets.push(
            resource.direct_url || resource.exact_search_url || phase.fallback_search_url || '',
          )
          targets.push(resource.search_url || '')
        } else {
          targets.push(phase.fallback_search_url || '')
        }
      }
    }
  }
  return targets.filter(Boolean).sort()
}

/** Remove one occurrence per expected target; null means an expected relationship was not emitted. */
function withoutExpectedTargets(targets: string[], expected: string[]): string[] | null {
  const remaining = [...targets]
  for (const target of expected) {
    const index = remaining.indexOf(target)
    if (index === -1) return null
    remaining.splice(index, 1)
  }
  return remaining
}

/**
 * Package-level current-ARES proof: exact Section-C grids/striping, page breaks, hyperlink targets,
 * and the targets implied by the input JSON. This catches layout/relationship drift that mammoth's
 * semantic text comparison intentionally cannot see.
 */
export async function compareLessonSequencePackage(
  generated: Buffer,
  approved: Buffer,
  data: AresDataObject,
): Promise<boolean> {
  const lessons = data.LESSONS as LessonWithResources[]
  const [gen, oracle] = await Promise.all([packageXml(generated), packageXml(approved)])
  const genTables = implementationTables(gen.document)
  const oracleTables = implementationTables(oracle.document)
  const expectedWidths = [1520, 3040, 3040, 3040, 3040]
  const widthsMatch =
    genTables.length === lessons.length &&
    genTables.every(
      (table) => JSON.stringify(tableWidths(table)) === JSON.stringify(expectedWidths),
    ) &&
    JSON.stringify(genTables.map(tableWidths)) === JSON.stringify(oracleTables.map(tableWidths))
  const fillsMatch =
    genTables.length === oracleTables.length &&
    JSON.stringify(genTables.map(tableFills)) === JSON.stringify(oracleTables.map(tableFills))

  const pageBreaks = (xml: string) =>
    (xml.match(/<w:br[^>]*w:type="page"[^>]*\/?\s*>/g) ?? []).length
  const breaksMatch = pageBreaks(gen.document) === pageBreaks(oracle.document)
  const generatedTargets = hyperlinkTargets(gen.relationships)
  const oracleTargets = hyperlinkTargets(oracle.relationships)
  const expectedResourceTargets = expectedResourceHyperlinks(lessons)
  const expectedProseTargets = lessonSequenceProseHyperlinkTargets(data)
  const expectedAttributionTargets = expectedAttributionHyperlinks(lessons.length)
  const expectedTargets = [
    ...expectedResourceTargets,
    ...expectedProseTargets,
    ...expectedAttributionTargets,
  ].sort()
  // The approved DOCX predates Lesson3's parenthesized-prose hyperlink feature. Remove exactly the
  // prose relationships expected from the current input before comparing its resource relationships
  // to that oracle; the full generated list is independently checked against the complete input.
  const generatedResourceTargets = withoutExpectedTargets(generatedTargets, expectedProseTargets)
  const linksMatch =
    generatedResourceTargets !== null &&
    JSON.stringify(generatedResourceTargets) === JSON.stringify(oracleTargets)
  // The committed upstream DOCX oracle predates the JSON host rename (`ares.edu` → `ares.local`).
  // Bound that known deployment-host variance only; paths, ports, queries, counts, and ordering must
  // still match. The generated links themselves must exactly match the supplied JSON below.
  const normalizeAresHost = (target: string): string => {
    const url = new URL(target)
    if (url.hostname === 'ares.local') url.hostname = 'ares.edu'
    return url.toString()
  }
  const hostOnlyLinksMatch =
    generatedResourceTargets !== null &&
    JSON.stringify(generatedResourceTargets.map(normalizeAresHost)) ===
      JSON.stringify(oracleTargets.map(normalizeAresHost))
  const inputLinksMatch = JSON.stringify(generatedTargets) === JSON.stringify(expectedTargets)
  const safeLinks = generatedTargets.every((target) => /^https?:\/\//.test(target))

  console.log('\n── LessonSequence package structure ────────────')
  console.log(
    `  ${widthsMatch ? '✓' : '✗'} ${genTables.length} Section-C tables use exact 1520/3040×4 widths`,
  )
  console.log(`  ${fillsMatch ? '✓' : '✗'} Section-C fills/striping match upstream`)
  console.log(
    `  ${breaksMatch ? '✓' : '✗'} page-break count matches upstream (${pageBreaks(gen.document)})`,
  )
  console.log(
    `  ${linksMatch || hostOnlyLinksMatch ? '✓' : '✗'} resource hyperlink targets match upstream` +
      `${hostOnlyLinksMatch && !linksMatch ? ' except bounded ares.edu→ares.local host migration' : ''}` +
      ` (${generatedResourceTargets?.length ?? 'missing expected prose target'})`,
  )
  if (!linksMatch && !hostOnlyLinksMatch) {
    const resourceTargets = generatedResourceTargets ?? []
    const index =
      Math.max(resourceTargets.length, oracleTargets.length) > 0
        ? Array.from({ length: Math.max(resourceTargets.length, oracleTargets.length) }).findIndex(
            (_, i) => resourceTargets[i] !== oracleTargets[i],
          )
        : -1
    console.log(
      `      generated resources=${generatedResourceTargets?.length ?? 'invalid'} upstream=${oracleTargets.length}; first diff #${index}`,
    )
    if (index >= 0) {
      console.log(`      generated: ${JSON.stringify(resourceTargets[index])}`)
      console.log(`      upstream : ${JSON.stringify(oracleTargets[index])}`)
    }
  }
  console.log(
    `  ${inputLinksMatch ? '✓' : '✗'} all hyperlink targets match supplied resources + linkable prose` +
      ` + attribution (${expectedResourceTargets.length} + ${expectedProseTargets.length} + ${expectedAttributionTargets.length})`,
  )
  console.log(`  ${safeLinks ? '✓' : '✗'} every emitted hyperlink is http(s)`)
  return (
    widthsMatch &&
    fillsMatch &&
    breaksMatch &&
    (linksMatch || hostOnlyLinksMatch) &&
    inputLinksMatch &&
    safeLinks
  )
}
