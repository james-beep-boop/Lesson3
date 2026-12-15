/**
 * Shared by the Word/PDF golden tests for issue 897 (`tests/unit/outsideLinkExport.spec.ts` and
 * `tests/int/outsideLinkPdf.int.spec.ts`): a plan with two outside links (YouTube and PhET, as in
 * Mark's plans), and the export run the way the export job and endpoint run it.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterAll, beforeAll } from 'vitest'

import type { LessonBundleVersion } from '../../src/payload-types'
import { plan as companionPlan } from '../fixtures/companion-documents/plan'

export const YOUTUBE = 'https://www.youtube.com/watch?v=Xx7l0tqk1VU'
export const PHET = 'https://phet.colorado.edu/en/simulations/ph-scale'

export const plan: LessonBundleVersion = {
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

/** The Word export's file name → SHA-256, recorded before the labels existed. */
export const golden = JSON.parse(
  readFileSync(join(__dirname, '../fixtures/offline-links/export-golden.json'), 'utf8'),
) as Record<string, string>

/**
 * The PDF export's file name → SHA-256, recorded from `origin/main` by running the PDF test
 * against the real converter (see the header of `tests/int/outsideLinkPdf.int.spec.ts`).
 */
export const pdfGolden = JSON.parse(
  readFileSync(join(__dirname, '../fixtures/offline-links/pdf-export-golden.json'), 'utf8'),
) as Record<string, string>

export const sha256 = (bytes: Buffer | Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

/** Gives the calling test file its own artifact cache folder, removed afterwards. */
export function isolateArtifactCache() {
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
}

/** The export as the job makes and the endpoint serves it: file name → bytes. */
export async function exportFiles(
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
