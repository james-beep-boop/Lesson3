/**
 * Issue 1165: `mode` in the credits file is the only switch. With it set to `final`, every lesson
 * plan document, credited slide and every teacher aid prints the final text, with no code change. (The
 * shipped mode is covered by `generatorUpgrade.spec.ts` and `deckBuilder.spec.ts`.)
 *
 * In a file of its own: the vendored code reads ATTRIBUTION_YAML once, when it is first loaded.
 */
import { rmSync } from 'node:fs'
import { dirname } from 'node:path'

import JSZip from 'jszip'
import { afterAll, afterEach, expect, it, vi } from 'vitest'

import sample from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { buildDeck } from '../../src/decks'
import { buildAidsZip } from '../../src/decks/buildAids'
import rawBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import manifest from '../../src/decks/vendor/fixtures/L1.manifest.json'
import { bundleToAresData } from '../../src/generator/adapter'
import { generateBundleDocx } from '../../src/generator/index'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { LessonBundleVersion } from '../../src/payload-types'
import { attributionText, xmlText } from '../helpers/attributionText'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

/** Lesson3's own credits file with only its `mode` line changed. */
const finalConfig = await vi.hoisted(async () => {
  const { mkdtempSync, readFileSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const file = join(mkdtempSync(join(tmpdir(), 'attribution-mode-')), 'attribution.yaml')
  const shipped = readFileSync(join(process.cwd(), 'src/generator/config/attribution.yaml'), 'utf8')
  writeFileSync(file, shipped.replace(/^mode: (draft|final)$/m, 'mode: final'))
  process.env.ATTRIBUTION_YAML = file
  return file
})
const credits = attributionText(finalConfig)

afterEach(() => vi.unstubAllEnvs())
afterAll(() => rmSync(dirname(finalConfig), { recursive: true, force: true }))

async function partsText(file: Buffer, pattern: RegExp) {
  const parts = (await JSZip.loadAsync(file)).file(pattern)
  return Promise.all(parts.map(async (part) => xmlText(await part.async('string'))))
}

it('prints the final text in all six lesson plan documents', async () => {
  expect(credits.mode).toBe('final')
  const version = rawToBundle(sample) as unknown as LessonBundleVersion
  const { lessonSequence, ...others } = await generateBundleDocx(bundleToAresData(version))
  const [plan] = await partsText(lessonSequence, /^word\/document\.xml$/)
  for (const line of credits.header) expect(plan).toContain(line)
  expect(plan).not.toContain('DRAFT')
  for (const [name, docx] of Object.entries(others)) {
    expect(await partsText(docx!, /^word\/footer\d+\.xml$/), name).toEqual([credits.footer])
  }
}, 60_000)

it.each([false, true])(
  'prints final credits on the title and last shown slide (hidden summary: %s)',
  async (hidden) => {
    vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
    const spec = pilotDeckSpec()
    const bundle = withAresIds(rawBundle)
    const deck = await JSZip.loadAsync(
      await buildDeck(
        { ...spec, summary: { ...spec.summary, teacher_only: hidden } },
        bundle,
        manifest.lesson,
      ),
    )
    for (let number = 1; number <= manifest.slideCount; number++) {
      const slide = await deck.file(`ppt/slides/slide${number}.xml`)!.async('string')
      expect(slide).toContain('descr="ARES Education logo"')
      expect(slide).toContain('descr="SeaVuria logo"')
      if (number === manifest.slideCount) {
        expect(/<p:sld [^>]*show="0"/.test(slide)).toBe(hidden)
      }
      const credited = number === 1 || number === manifest.slideCount - Number(hidden)
      expect(xmlText(slide).includes(credits.footer)).toBe(credited)
      expect(xmlText(slide)).not.toContain('DRAFT')
      const notes = await deck.file(`ppt/notesSlides/notesSlide${number}.xml`)!.async('string')
      expect(xmlText(notes)).toContain(credits.footer)
    }
  },
  60_000,
)

it('prints final credits on every teacher aid page', async () => {
  const spec = pilotDeckSpec()
  const bundle = withAresIds(rawBundle)
  const sheet = { title: 'Cells', slide: spec.slides[0]!.title, intro: '', sections: [] }
  const aids = { aids: [{ kind: 'reference_sheet', ...sheet }] }
  const zip = await JSZip.loadAsync(
    await buildAidsZip(spec, bundle, manifest.lesson, aids, new Date('2026-12-22T00:00:00Z')),
  )
  expect(Object.keys(zip.files)).toHaveLength(2)
  const { subject, grade, substrand_name } = bundle.META
  const lesson = bundle.LESSONS[manifest.lesson - 1]!
  const caption = `${subject} Grade ${grade} · ${substrand_name} · Lesson ${manifest.lesson} · ${lesson.title}`
  for (const file of Object.values(zip.files)) {
    const footers = await partsText(await file.async('nodebuffer'), /^word\/footer\d+\.xml$/)
    const prefix = file.name.endsWith('_TeacherNotes.docx') ? '' : caption
    expect(footers, file.name).toEqual([prefix + credits.footer])
  }
}, 60_000)
