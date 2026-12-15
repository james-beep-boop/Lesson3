/**
 * Offline school labels (issue 897) are for the web view only: the Word and PDF exports of a plan
 * with outside links (YouTube and PhET, as in Mark's plans) must stay byte for byte what they were.
 *
 * Runs the real export pipeline (`produceArtifacts` and `loadCachedExportZip`, as the export job
 * and endpoint do) and compares every file in the Word export with `export-golden.json`. That file
 * was recorded by this test run against `origin/main`'s code before the labels existed. The DOCX
 * output is deterministic, so any change to any byte fails here.
 *
 * The PDF export is each DOCX converted by Gotenberg (`docxToPdf`, the only PDF path, outside this
 * code). The test checks the converter receives exactly the golden DOCX bytes for every document and
 * that the export serves the converter's output unchanged, so the PDF export cannot change either.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterAll, beforeAll, expect, it } from 'vitest'

import type { LessonBundleVersion } from '../../src/payload-types'
import { plan as companionPlan } from '../fixtures/companion-documents/plan'

const YOUTUBE = 'https://www.youtube.com/watch?v=Xx7l0tqk1VU'
const PHET = 'https://phet.colorado.edu/en/simulations/ph-scale'

const plan: LessonBundleVersion = {
  ...companionPlan,
  lessons: companionPlan.lessons!.map((lesson, index) =>
    index === 0
      ? {
          ...lesson,
          framework: lesson.framework!.map((phase, i) =>
            i === 0
              ? {
                  ...phase,
                  learnerExperience: `Watch the pH video (${YOUTUBE}).\n- Try the PhET pH scale (${PHET}).`,
                }
              : phase,
          ),
        }
      : lesson,
  ),
}

const golden = JSON.parse(
  readFileSync(join(__dirname, '../fixtures/offline-links/export-golden.json'), 'utf8'),
) as Record<string, string>
const sha256 = (bytes: Buffer | Uint8Array) => createHash('sha256').update(bytes).digest('hex')

let cacheDir: string
const previousCacheDir = process.env.ARTIFACT_CACHE_DIR
beforeAll(async () => {
  // The artifact cache reads its folder when it is first imported.
  cacheDir = await mkdtemp(join(tmpdir(), 'offline-links-'))
  process.env.ARTIFACT_CACHE_DIR = cacheDir
})
afterAll(async () => {
  if (previousCacheDir === undefined) delete process.env.ARTIFACT_CACHE_DIR
  else process.env.ARTIFACT_CACHE_DIR = previousCacheDir
  await rm(cacheDir, { recursive: true, force: true })
})

/** The export as the job makes and the endpoint serves it: file name → bytes. */
async function exportFiles(
  kind: 'docx' | 'pdf',
  convert: (docx: Buffer, filename: string) => Promise<Buffer>,
) {
  const { generateFromVersionSnapshot } = await import('../../src/generator/generateForVersion')
  const { loadCachedExportZip, produceArtifacts, safePrefix } =
    await import('../../src/generator/exportArtifacts')
  const spec = { scope: `offline-links-golden`, kind }
  await produceArtifacts(
    spec,
    await generateFromVersionSnapshot(plan),
    safePrefix(plan.meta?.filePrefix),
    convert,
  )
  const zip = await JSZip.loadAsync((await loadCachedExportZip(spec))!)
  const files: Record<string, Buffer> = {}
  for (const name of Object.keys(zip.files).sort())
    files[name] = await zip.file(name)!.async('nodebuffer')
  return files
}

it('writes a Word export identical, byte for byte, to the one before the labels', async () => {
  const files = await exportFiles('docx', async () => {
    throw new Error('a Word export never converts')
  })
  expect(
    Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes)])),
  ).toEqual(golden)
  // The outside links are real hyperlinks in the document, with no label.
  const lessonSequence = Object.keys(files).find((name) =>
    name.endsWith('_CBE_LessonSequence.docx'),
  )
  const docx = await JSZip.loadAsync(files[lessonSequence!]!)
  const rels = await docx.file('word/_rels/document.xml.rels')!.async('string')
  expect(rels).toContain(YOUTUBE)
  expect(rels).toContain(PHET)
  expect(await docx.file('word/document.xml')!.async('string')).not.toContain('needs internet')
})

it('hands the PDF converter the same DOCX bytes and serves its output unchanged', async () => {
  const converted: Record<string, string> = {}
  const files = await exportFiles('pdf', async (docx, filename) => {
    converted[filename] = sha256(docx)
    return Buffer.from(`pdf of ${filename}`)
  })
  expect(converted).toEqual(golden)
  expect(Object.keys(files)).toEqual(
    Object.keys(golden).map((name) => name.replace(/\.docx$/, '.pdf')),
  )
  for (const [name, bytes] of Object.entries(files))
    expect(bytes.toString()).toBe(`pdf of ${name.replace(/\.pdf$/, '.docx')}`)
})
