/**
 * `scripts/compare-decks.ts` wraps `compareDecks` (tested in compareDecks.spec.ts) for a person or CI job:
 * exit 0 same, 1 different, 2 bad or missing file; and a folder mode that pairs decks by name. Small
 * hand-made PPTX-shaped ZIPs keep this fast; the comparison itself is proven on real decks elsewhere.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import JSZip from 'jszip'
import { afterAll, beforeAll, expect, it } from 'vitest'

const SCRIPT = path.resolve(__dirname, '../../scripts/compare-decks.ts')
let dir: string

async function deck(slide7: string, created = '2026-01-05T08:00:00Z') {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<Types xmlns="urn:ct"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
  )
  zip.file(
    '_rels/.rels',
    '<Relationships xmlns="urn:r"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
  )
  zip.file('ppt/presentation.xml', '<p:presentation xmlns:p="urn:p"/>')
  zip.file(
    'docProps/core.xml',
    `<cp:coreProperties xmlns:cp="urn:cp" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="urn:xsi"><dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created></cp:coreProperties>`,
  )
  zip.file('ppt/slides/slide7.xml', slide7)
  return zip.generateAsync({ type: 'nodebuffer' })
}

function write(file: string, bytes: Buffer | string) {
  const target = path.join(dir, file)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, bytes)
  return target
}

function run(...args: string[]) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, ...args], {
    encoding: 'utf8',
  })
  return { status: result.status, out: `${result.stdout}${result.stderr}` }
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'compare-decks-'))
  const original = await deck('<p>Cells</p>')
  write('a/L1.pptx', original)
  write('b/L1.pptx', await deck('<p>Cells</p>', '2026-06-20T15:30:00Z'))
  write('a/L2.pptx', original)
  write('b/L2.pptx', await deck('<p>Tissues</p>'))
  write('a/L3.pptx', original)
  write('a/notes.txt', 'not a deck')
  write('b/L4.pptx', original)
  write('same/L1.pptx', original)
  write('restamped/L1.pptx', await deck('<p>Cells</p>', '2026-09-01T10:00:00Z'))
  write('broken.pptx', 'not a zip')
  // One bad pair (a cut-short deck), one different pair, one deck on one side only.
  write('batchA/L1.pptx', original.subarray(0, original.length - 30))
  write('batchB/L1.pptx', original)
  write('batchA/L2.pptx', original)
  write('batchB/L2.pptx', await deck('<p>Tissues</p>'))
  write('batchA/L3.pptx', original)
  // Two folders with no decks in them.
  write('notesA/notes.txt', 'not a deck')
  write('notesB/notes.txt', 'not a deck')
  // A folder named like a deck is not one.
  write('same/archive.pptx/inside.txt', 'x')
  write('restamped/archive.pptx/inside.txt', 'x')
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('exits 0 and prints "Same deck" for two builds that differ only in their stamps', () => {
  const { status, out } = run(path.join(dir, 'a/L1.pptx'), path.join(dir, 'b/L1.pptx'))
  expect(out.trim()).toBe('Same deck')
  expect(status).toBe(0)
}, 60_000)

it('exits 1 and prints one line per difference', () => {
  const { status, out } = run(path.join(dir, 'a/L2.pptx'), path.join(dir, 'b/L2.pptx'))
  expect(out.trim()).toBe('ppt/slides/slide7.xml  slide 7  content')
  expect(status).toBe(1)
}, 60_000)

it('exits 2 for a missing file or one that is not a presentation', () => {
  const missing = run(path.join(dir, 'a/L1.pptx'), path.join(dir, 'missing.pptx'))
  expect(missing.status).toBe(2)
  expect(missing.out).toContain('missing.pptx')

  const broken = run(path.join(dir, 'a/L1.pptx'), path.join(dir, 'broken.pptx'))
  expect(broken.status).toBe(2)
  expect(broken.out).toContain('deck B is not a PPTX (ZIP) file')

  expect(run(path.join(dir, 'a/L1.pptx')).status).toBe(2)
}, 60_000)

it('compares two folders by file name and summarises the result', () => {
  const { status, out } = run(path.join(dir, 'a'), path.join(dir, 'b'))
  expect(out.trim().split('\n')).toEqual([
    'L1.pptx: same',
    'L2.pptx: different',
    '  ppt/slides/slide7.xml  slide 7  content',
    'L3.pptx: only in A',
    'L4.pptx: only in B',
    '1 same, 1 different, 1 only in A, 1 only in B',
  ])
  expect(status).toBe(1)
}, 60_000)

it('exits 0 when every deck in both folders matches, skipping folders named like decks', () => {
  const { status, out } = run(path.join(dir, 'same'), path.join(dir, 'restamped'))
  expect(out.trim().split('\n')).toEqual(['L1.pptx: same', '1 same, 0 different'])
  expect(status).toBe(0)
}, 60_000)

it('reports a bad pair in folder mode, still compares the rest, and exits 2', () => {
  const { status, out } = run(path.join(dir, 'batchA'), path.join(dir, 'batchB'))
  const lines = out.trim().split('\n')
  expect(lines[0]).toMatch(/^L1\.pptx: unreadable: .*deck A is not a PPTX \(ZIP\) file/)
  expect(lines.slice(1)).toEqual([
    'L2.pptx: different',
    '  ppt/slides/slide7.xml  slide 7  content',
    'L3.pptx: only in A',
    '0 same, 1 different, 1 only in A, 1 unreadable',
  ])
  expect(status).toBe(2)
}, 60_000)

it('reports a missing or changed package part as a difference, exiting 1', async () => {
  const good = path.join(dir, 'a/L1.pptx')
  const edited = async (file: string, edit: (zip: JSZip) => void) => {
    const zip = await JSZip.loadAsync(readFileSync(good))
    edit(zip)
    return write(file, await zip.generateAsync({ type: 'nodebuffer' }))
  }
  const noRels = await edited('no-rels.pptx', (zip) => zip.remove('_rels/.rels'))
  const emptyPresentation = await edited('empty-presentation.pptx', (zip) =>
    zip.file('ppt/presentation.xml', ''),
  )
  for (const [bad, line] of [
    [noRels, '_rels/.rels  missing-in-b'],
    [emptyPresentation, 'ppt/presentation.xml  content'],
  ] as const) {
    const { status, out } = run(good, bad)
    expect(out.trim()).toBe(line)
    expect(status).toBe(1)
  }
}, 60_000)

it('prints a zero summary and exits 0 for two folders with no decks', () => {
  const { status, out } = run(path.join(dir, 'notesA'), path.join(dir, 'notesB'))
  expect(out.trim()).toBe('0 same, 0 different')
  expect(status).toBe(0)
}, 60_000)
