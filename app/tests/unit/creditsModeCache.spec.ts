/**
 * Issue 1165: a download is served from the cache, so switching `mode` in the credits file must also
 * move every cache entry. Each "start" below loads the app's modules afresh with only that line
 * changed and the same cache folder, as a restart does.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeEach, expect, it, vi } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'credits-mode-cache-'))
const shipped = readFileSync(join(process.cwd(), 'src/generator/config/attribution.yaml'), 'utf8')
const require = createRequire(import.meta.url)

beforeEach(() => {
  vi.stubEnv('ARTIFACT_CACHE_DIR', mkdtempSync(join(dir, 'cache-')))
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

async function start(mode: 'draft' | 'final') {
  const file = join(dir, `${mode}.yaml`)
  writeFileSync(file, shipped.replace(/^mode: (draft|final)$/m, `mode: ${mode}`))
  vi.stubEnv('ATTRIBUTION_YAML', file)
  vi.resetModules()
  // The vendored file is a Node module, which Vitest's reset does not reach.
  delete require.cache[require.resolve('../../src/generator/vendor/lib/attribution.js')]
  const cache = await import('../../src/generator/artifactCache')
  const exports = await import('../../src/generator/exportArtifacts')
  const { GENERATOR_RENDER_VERSION } = await import('../../src/generator/renderVersion')
  const { HTML_RENDER_CACHE_VERSION } = await import('../../src/generator/htmlSectionsCache')
  const { DECK_RENDER_VERSION, deckArtifactKeys } = await import('../../src/decks/renderVersion')
  const deck = deckArtifactKeys({ versionId: 3, planVersionId: 7, lessonNumber: 1, pictures: [] })
  return {
    ...cache,
    ...exports,
    deck,
    page: HTML_RENDER_CACHE_VERSION,
    // What `payload.config.ts` compares at start-up.
    stamp: `generator ${GENERATOR_RENDER_VERSION}, deck ${DECK_RENDER_VERSION}`,
  }
}

const generated = {
  lessonSequence: Buffer.from('seq'),
  finalExplanation: null,
  teacherKey: null,
  summaryTable: null,
  compactTeacherGuide: Buffer.from('guide'),
  studentSummaryTable: Buffer.from('table'),
}

it.each([
  ['draft', 'final'],
  ['final', 'draft'],
] as const)(
  'never serves files made in %s mode after a switch to %s',
  async (from, to) => {
    const before = await start(from)
    for (const kind of ['docx', 'pdf'] as const) {
      const spec = { scope: before.versionScope(7), kind }
      await before.produceArtifacts(spec, generated, 'P', async (docx) => docx)
      expect(await before.isExportReady(spec)).toBe(true)
    }
    await before.putArtifact(before.deck.pptxKey, Buffer.from('pptx'))
    await before.putArtifact(before.deck.pdfKey, Buffer.from('pdf'))

    const after = await start(to)
    for (const kind of ['docx', 'pdf'] as const) {
      const spec = { scope: after.versionScope(7), kind }
      expect(await after.loadCachedExportZip(spec), kind).toBeNull()
      expect(await after.loadCachedDeliverable(spec, 'lessonSequence')).toEqual({ state: 'cold' })
    }
    expect(await after.getArtifact(after.deck.pptxKey)).toBeNull()
    expect(await after.getArtifact(after.deck.pdfKey)).toBeNull()
    expect(after.page).not.toBe(before.page)
  },
  60_000,
)

it('empties the cache at the first start after a switch, and only then', async () => {
  const draft = await start('draft')
  expect(await draft.clearArtifactsForNewRender(draft.stamp)).toBe(true)
  const restarted = await start('draft')
  expect(await restarted.clearArtifactsForNewRender(restarted.stamp)).toBe(false)
  const final = await start('final')
  expect(await final.clearArtifactsForNewRender(final.stamp)).toBe(true)
}, 60_000)
