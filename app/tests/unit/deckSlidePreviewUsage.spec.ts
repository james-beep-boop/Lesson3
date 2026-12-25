/**
 * Usage counts (issue 877): *Show real slide* counts `presentation-viewed` only when it sends a slide.
 * A build the builder refuses (no slide, only its notes) is not a presentation viewed. The build,
 * the PDF step and the reads are faked; the endpoint's own branch is real.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const build = vi.fn()
vi.mock('../../src/decks/renderVersion', () => ({
  buildDeckFromSpec: (...a: unknown[]) => build(...a),
}))
vi.mock('../../src/decks/buildMessages', () => ({
  builderNotes: () => ({ errors: [{ text: 'No ARES IDs', plain: true }], warnings: [] }),
  deckEntryPage: () => 0,
  fitRefusalLines: () => [],
  newBuilderErrors: () => [],
}))
vi.mock('../../src/decks/referenceFigures', () => ({
  singlePagePdf: async () => Buffer.from('page'),
}))
vi.mock('../../src/decks/storage', () => ({
  deckFieldSplit: {},
  readDeckSpec: () => ({ slides: [{}] }),
}))
vi.mock('../../src/generator/docxToPdf', () => ({
  PdfConversionError: class extends Error {},
  pptxToPdf: async () => Buffer.from('pdf'),
}))
vi.mock('../../src/hooks/bundleVersion', () => ({ VERSION_EDITOR_KEYS: [] }))
vi.mock('../../src/hooks/fieldSplit', () => ({ applyEditorFieldSplit: () => ({ spec: {} }) }))
vi.mock('../../src/lib/conversionLimit', () => ({
  runWithConversionSlot: (work: () => unknown) => work(),
}))
vi.mock('../../src/lib/rateLimit', () => ({ enforceUserRateLimit: async () => null }))
vi.mock('../../src/lib/versionReadAccess', () => ({ allowDraftBaseRead: () => {} }))
vi.mock('../../src/endpoints/previewParse', () => ({
  parsePreviewForm: async () => ({ candidate: {} }),
}))
vi.mock('../../src/endpoints/downloadDeck', () => ({
  readDeckBuildInputs: async () => ({
    version: { id: 7 },
    planVersion: { lessons: [{ number: 2, lessonId: 'L2' }] },
    planId: 5,
    deck: { lessonNumber: 2 },
  }),
}))
const countUsage = vi.fn(async (..._args: unknown[]) => {})
vi.mock('../../src/lib/usageCounts', async (original) => ({
  ...(await original<typeof import('../../src/lib/usageCounts')>()),
  countUsage: (...args: unknown[]) => countUsage(...args),
}))

import { deckSlidePreviewEndpoint } from '../../src/endpoints/deckSlidePreview'

const editor = {
  id: 3,
  collection: 'users',
  assignments: [{ role: 'editor', subjectGrade: 9 }],
}

const preview = async () => {
  const req = {
    user: editor,
    routeParams: { id: '7' },
    query: {},
    payload: {
      findByID: async () => ({ id: 7, deck: 4, subjectGrade: 9 }),
      logger: { error: vi.fn() },
    },
  }
  const res = await deckSlidePreviewEndpoint.handler(req as never)
  return (await res.json()) as { pdf: string | null }
}

beforeEach(() => countUsage.mockClear())

describe('presentation-viewed', () => {
  it('counts a slide sent, against its lesson', async () => {
    build.mockResolvedValue({ pptx: Buffer.from('pptx'), report: { slides: [] } })
    expect((await preview()).pdf).toBeTruthy()
    expect(countUsage).toHaveBeenCalledWith(expect.anything(), editor, 'presentation-viewed', [
      { planId: 5, lessonKey: 'ares:L2' },
    ])
  })

  it('counts nothing when the builder refuses and only its notes are sent', async () => {
    build.mockResolvedValue({ pptx: null, report: { slides: [] } })
    expect((await preview()).pdf).toBeNull()
    expect(countUsage).not.toHaveBeenCalled()
  })
})
