/**
 * Usage counts (issue 877): *Show real slide* counts `presentation-viewed` only when it sends a slide.
 * A build the builder refuses (no slide, only its notes) is not a presentation viewed. A saved
 * preview that fails offers a way back to the lesson. The build, PDF step and reads are faked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const build = vi.fn()
vi.mock('../../src/decks/renderVersion', () => ({
  buildDeckFromSpec: (...a: unknown[]) => build(...a),
  storedDeckInputs: async () => ({ spec: { slides: [{}] } }),
}))
vi.mock('../../src/decks/referenceFigures', () => ({
  singlePagePdf: async () => Buffer.from('page'),
}))
vi.mock('../../src/decks/storage', () => ({
  deckFieldSplit: {},
  readDeckSpec: () => ({ slides: [{}] }),
}))
const convert = vi.fn(async () => Buffer.from('pdf'))
vi.mock('../../src/generator/docxToPdf', () => ({
  PdfConversionError: class extends Error {},
  pptxToPdf: () => convert(),
}))
vi.mock('../../src/hooks/bundleVersion', () => ({ VERSION_EDITOR_KEYS: [] }))
vi.mock('../../src/hooks/fieldSplit', () => ({ applyEditorFieldSplit: () => ({ spec: {} }) }))
const runInSlot = vi.fn((work: () => unknown) => work())
vi.mock('../../src/lib/conversionLimit', () => ({
  runWithConversionSlot: (work: () => unknown) => runInSlot(work),
}))
const rateLimit = vi.fn<() => Promise<Response | null>>(async () => null)
vi.mock('../../src/lib/rateLimit', () => ({ enforceUserRateLimit: () => rateLimit() }))
vi.mock('../../src/lib/versionReadAccess', () => ({ allowDraftBaseRead: () => {} }))
vi.mock('../../src/endpoints/previewParse', () => ({
  parsePreviewForm: async () => ({ candidate: {} }),
}))
vi.mock('../../src/endpoints/downloadDeck', () => ({
  readDeckBuildInputs: async () => ({
    version: { id: 7 },
    planVersion: { id: 6, lessons: [{ number: 2, lessonId: 'L2' }] },
    planId: 5,
    deck: { lessonNumber: 2 },
  }),
}))
const countUsage = vi.fn(async (..._args: unknown[]) => {})
vi.mock('../../src/lib/usageCounts', async (original) => ({
  ...(await original<typeof import('../../src/lib/usageCounts')>()),
  countUsage: (...args: unknown[]) => countUsage(...args),
}))

import { NO_PLAN_IDS } from '../../src/decks/buildMessages'
import {
  deckSlidePreviewEndpoint,
  savedDeckSlidePreviewEndpoint,
} from '../../src/endpoints/deckSlidePreview'
import { PdfConversionError } from '../../src/generator/docxToPdf'

const editor = {
  id: 3,
  collection: 'users',
  assignments: [{ role: 'editor', subjectGrade: 9 }],
}

const buildWithoutIds = {
  pptx: null,
  report: { slides: [], errors: [NO_PLAN_IDS], errorPages: [null], warnings: [] },
}

const request = (user = editor) => ({
  user,
  routeParams: { id: '7' },
  query: {},
  payload: {
    findByID: async () => ({ id: 7, deck: 4, subjectGrade: 9 }),
    logger: { error: vi.fn() },
  },
})

const preview = async () => {
  const res = await deckSlidePreviewEndpoint.handler(request() as never)
  return (await res.json()) as { pdf: string | null }
}

beforeEach(() => {
  countUsage.mockClear()
  build.mockResolvedValue({
    pptx: Buffer.from('pptx'),
    report: { slides: ['title', 'phase'], errors: [], warnings: [] },
  })
})

describe('presentation-viewed', () => {
  it('counts a slide sent, against its lesson', async () => {
    expect((await preview()).pdf).toBeTruthy()
    expect(countUsage).toHaveBeenCalledWith(expect.anything(), editor, 'presentation-viewed', [
      { planId: 5, lessonKey: 'ares:L2' },
    ])
  })

  it('counts nothing when the builder refuses and only its notes are sent', async () => {
    build.mockResolvedValueOnce(buildWithoutIds)
    expect(await preview()).toMatchObject({
      pdf: null,
      errors: [{ text: NO_PLAN_IDS, plain: true }],
    })
    expect(countUsage).not.toHaveBeenCalled()
  })
})

describe('saved slide preview errors', () => {
  it.each([
    {
      status: 422,
      message: NO_PLAN_IDS,
      fail: () => build.mockResolvedValueOnce(buildWithoutIds),
    },
    {
      status: 503,
      message: 'Try again in a moment.',
      fail: () => runInSlot.mockResolvedValueOnce(null),
    },
    {
      status: 502,
      message: 'Could not make a PDF of this slide.',
      fail: () => convert.mockRejectedValueOnce(new PdfConversionError('converter unavailable')),
    },
    {
      status: 429,
      message: 'Too many slide previews.',
      retryAfter: '15',
      fail: () =>
        rateLimit.mockResolvedValueOnce(
          new Response(null, {
            status: 429,
            headers: { 'Retry-After': '15' },
          }),
        ),
    },
  ])(
    'shows a lesson link and an explanation for a $status failure',
    async ({ status, message, retryAfter, fail }) => {
      fail()
      const res = await savedDeckSlidePreviewEndpoint.handler(
        request({ ...editor, assignments: [] }) as never,
      )
      expect(res.status).toBe(status)
      expect(res.headers.get('Content-Type')).toContain('text/html')
      expect(res.headers.get('Cache-Control')).toContain('no-store')
      expect(res.headers.get('Retry-After')).toBe(retryAfter ?? null)
      const html = await res.text()
      expect(html).toContain(message)
      expect(html).toContain('href="/lessons/5?version=6&amp;presentation=7#lesson-2"')
      expect(countUsage).not.toHaveBeenCalled()
    },
  )
})
