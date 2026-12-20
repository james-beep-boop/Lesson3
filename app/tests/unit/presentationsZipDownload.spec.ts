import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { downloadPlanDecksEndpoint } from '../../src/endpoints/downloadPlanDecks'
import { openArtifact } from '../../src/generator/artifactCache'
import { countUsage } from '../../src/lib/usageCounts'

vi.mock('../../src/decks/renderVersion', () => ({
  DECK_RENDER_VERSION: 1,
  deckVersionRenderer: async () => ({ slidesScope: 'test' }),
}))
vi.mock('../../src/generator/artifactCache', async (original) => ({
  ...(await original<typeof import('../../src/generator/artifactCache')>()),
  openArtifact: vi.fn(),
}))
vi.mock('../../src/lib/usageCounts', async (original) => ({
  ...(await original<typeof import('../../src/lib/usageCounts')>()),
  countUsage: vi.fn(),
}))

const user = { id: 3, collection: 'users' }
const lessons = [
  { number: 1, lessonId: 'L1' },
  { number: 2, lessonId: 'L2' },
]
const plan = { id: 4 }
const planVersion = { id: 5, lessonPlan: plan.id, lessons }
const decks = [
  { id: 6, officialVersion: 8, lessonNumber: 1 },
  { id: 7, officialVersion: 9, lessonNumber: 2 },
]
const versions = decks.map(({ id, officialVersion }) => ({ id: officialVersion, deck: id }))
const payload = {
  findByID: async ({ collection }: { collection: string }) =>
    collection === 'lesson-plans' ? plan : planVersion,
  find: async ({ collection }: { collection: string }) => ({
    docs: collection === 'decks' ? decks : versions,
  }),
}

async function getZip() {
  const stream = new PassThrough()
  vi.mocked(openArtifact).mockResolvedValueOnce({ stream, size: 8 })
  const req = { user, payload, routeParams: { id: String(planVersion.id) }, query: { as: 'pptx' } }
  const response = await downloadPlanDecksEndpoint.handler(req as never)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-length')).toBe('8')
  stream.write('head')
  const reader = response.body!.getReader()
  expect(await reader.read()).toEqual({ value: new Uint8Array(Buffer.from('head')), done: false })
  return { stream, reader }
}

beforeEach(() => vi.clearAllMocks())

describe('download all presentations Usage', () => {
  it('counts each lesson once after the cached ZIP is read to its end', async () => {
    const { stream, reader } = await getZip()
    expect(countUsage).not.toHaveBeenCalled()

    stream.end('tail')
    expect(await reader.read()).toEqual({ value: new Uint8Array(Buffer.from('tail')), done: false })
    expect((await reader.read()).done).toBe(true)
    expect(countUsage).toHaveBeenCalledExactlyOnceWith(payload, user, 'download-presentation', [
      { planId: plan.id, lessonKey: 'ares:L1' },
      { planId: plan.id, lessonKey: 'ares:L2' },
    ])
  })

  it('counts nothing when the response is cancelled part-way', async () => {
    const { stream, reader } = await getZip()
    // Even when the remaining bytes are ready, an unread chunk must not count as sent.
    stream.end('tail')
    await new Promise((resolve) => setImmediate(resolve))
    await reader.cancel()
    expect(stream.destroyed).toBe(true)
    expect(countUsage).not.toHaveBeenCalled()
  })

  it('counts nothing when the cached ZIP stream fails part-way', async () => {
    const { stream, reader } = await getZip()
    stream.destroy(new Error('cache read failed'))
    await expect(reader.read()).rejects.toThrow('cache read failed')
    expect(countUsage).not.toHaveBeenCalled()
  })
})
