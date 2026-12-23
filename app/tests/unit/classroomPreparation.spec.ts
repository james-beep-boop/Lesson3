import type { PayloadRequest } from 'payload'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const {
  after,
  getArtifact,
  render,
  latestExportFailureAt,
  prepareVersionExport,
  consumeRateLimit,
} = vi.hoisted(() => ({
  after: vi.fn(),
  getArtifact: vi.fn(),
  render: vi.fn(),
  latestExportFailureAt: vi.fn(),
  prepareVersionExport: vi.fn(),
  consumeRateLimit: vi.fn(),
}))

vi.mock('next/server', () => ({ after }))
vi.mock('../../src/lib/classroomContent', () => ({
  readClassroomUnits: async () => [unit],
  readClassroomDecks: async () => [{ unit, deck, version: { id: 3 } }],
  classroomDeckArtifacts: async () => ({
    tag: '"deck-tag"',
    pptxKey: 'pptx',
    pdfKey: 'pdf',
    aidsKey: 'aids',
    render,
  }),
  classroomPlanScopes: async () => new Map([[2, 'plan-scope']]),
  classroomPlanTag: () => '"plan-tag"',
}))
vi.mock('../../src/generator/artifactCache', async (load) => ({
  ...(await load<typeof import('../../src/generator/artifactCache')>()),
  getArtifact,
}))
vi.mock('../../src/generator/exportArtifacts', async (load) => ({
  ...(await load<typeof import('../../src/generator/exportArtifacts')>()),
  loadCachedDeliverable: async () => ({ state: 'cold' }),
}))
vi.mock('../../src/lib/catalogueDeliverables', () => ({
  readCatalogueDeliverables: async () => new Map([[2, ['lessonSequence']]]),
}))
vi.mock('../../src/jobs/generateVersionArtifact', () => ({ latestExportFailureAt }))
vi.mock('../../src/endpoints/exportVersion', () => ({ prepareVersionExport }))
vi.mock('../../src/lib/rateLimit', () => ({ consumeRateLimit }))

import { classroomContentEndpoints } from '../../src/endpoints/classroomContent'
import {
  CLASSROOM_AIDS_PATH,
  CLASSROOM_DOCUMENT_PATH,
  CLASSROOM_PRESENTATION_PATH,
} from '../../src/lib/classroomManager'

const unit = { plan: { id: 1 }, version: { id: 2 } }
const deck = { id: 4, lessonNumber: 1 }
const req = {
  user: { collection: 'users', id: 1, _verified: true },
  headers: new Headers(),
  routeParams: { unitId: 'unit', lessonId: 'lesson', document: 'lessonSequence' },
  payload: {
    logger: { error: vi.fn(), warn: vi.fn() },
    findByID: async ({ collection }: { collection: string }) => {
      if (collection === 'lesson-plans') return { officialVersion: 2 }
      if (collection === 'decks') return { officialVersion: 3 }
      return unit.version
    },
  },
}

function get(path: string, format?: string) {
  const endpoint = classroomContentEndpoints.find((entry) => entry.path === path)!
  const url = `http://school.test${path}${format ? `?format=${format}` : ''}`
  return endpoint.handler({ ...req, url } as unknown as PayloadRequest)
}

async function expectBackoff(response: Response, seconds: number) {
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ error: 'preparation_failed' })
  expect(response.headers.get('retry-after')).toBe(String(seconds))
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  getArtifact.mockResolvedValue(null)
  consumeRateLimit.mockResolvedValue({ ok: true })
  latestExportFailureAt.mockResolvedValue(null)
})
afterEach(() => {
  // Fire the per-key cleanup so the next test starts without an old failure.
  vi.advanceTimersByTime(60_000)
  vi.useRealTimers()
})

it.each([
  { path: CLASSROOM_PRESENTATION_PATH, kind: 'pptx', throws: true },
  { path: CLASSROOM_PRESENTATION_PATH, kind: 'pdf', throws: false },
  { path: CLASSROOM_AIDS_PATH, kind: undefined, throws: false },
])('backs off after preparing $path ($kind) leaves no file', async ({ path, kind, throws }) => {
  if (throws) render.mockRejectedValue(new Error('Missing picture'))
  else render.mockResolvedValue(Buffer.from('render completed without caching'))

  expect((await get(path, kind)).status).toBe(202)
  await after.mock.calls[0]![0]
  await expectBackoff(await get(path, kind), 60)
  vi.advanceTimersByTime(20_000)
  await expectBackoff(await get(path, kind), 40)
  expect(render).toHaveBeenCalledTimes(1)
  expect(consumeRateLimit).toHaveBeenCalledTimes(1)

  getArtifact.mockResolvedValueOnce(Buffer.from('complete file'))
  const warm = await get(path, kind)
  expect(warm.status).toBe(200)
  expect(await warm.text()).toBe('complete file')

  vi.advanceTimersByTime(40_000)
  expect((await get(path, kind)).status).toBe(202)
  await after.mock.calls[1]![0]
  expect(render).toHaveBeenCalledTimes(2)
})

it('reports a failed document job before charging for or queuing another export', async () => {
  latestExportFailureAt.mockResolvedValue(Date.now() - 10_000)
  await expectBackoff(await get(CLASSROOM_DOCUMENT_PATH, 'pdf'), 50)
  expect(latestExportFailureAt).toHaveBeenCalledWith(req.payload, { versionId: 2, kind: 'pdf' })
  expect(consumeRateLimit).not.toHaveBeenCalled()
  expect(prepareVersionExport).not.toHaveBeenCalled()

  vi.advanceTimersByTime(50_000)
  expect((await get(CLASSROOM_DOCUMENT_PATH, 'pdf')).status).toBe(202)
  expect(prepareVersionExport).toHaveBeenCalledTimes(1)
})
