import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  downloadPlanDecksEndpoint,
  planDecksDownloadedEndpoint,
} from '../../src/endpoints/downloadPlanDecks'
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
/** The Official presentations now; a test may change them part-way through a download. */
let shown = decks
const payload = {
  findByID: async ({ collection, id }: { collection: string; id: number }) =>
    collection === 'lesson-plans' ? plan : { ...planVersion, id },
  find: async ({ collection }: { collection: string }) => ({
    docs: collection === 'decks' ? shown : versions,
  }),
}

const request = (query: Record<string, string>, caller = user, id = planVersion.id) =>
  ({ user: caller, payload, routeParams: { id: String(id) }, query }) as never

async function getZip() {
  const stream = new PassThrough()
  vi.mocked(openArtifact).mockResolvedValueOnce({ stream, size: 8 })
  const response = await downloadPlanDecksEndpoint.handler(request({ as: 'pptx' }))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-length')).toBe('8')
  stream.write('head')
  const reader = response.body!.getReader()
  expect(await reader.read()).toEqual({ value: new Uint8Array(Buffer.from('head')), done: false })
  const { pathname, searchParams } = new URL(
    response.headers.get('x-downloaded-url')!,
    'http://localhost',
  )
  expect(pathname).toBe(`/api/lesson-plan-presentations/${planVersion.id}/downloaded`)
  return { stream, reader, query: Object.fromEntries(searchParams) }
}

beforeEach(() => {
  vi.clearAllMocks()
  shown = decks
})

describe('download all presentations Usage', () => {
  it('counts each lesson once when the page reports the download, and not again', async () => {
    const { query } = await getZip()
    expect(countUsage).not.toHaveBeenCalled()

    const report = await planDecksDownloadedEndpoint.handler(request(query))
    expect(report.status).toBe(204)
    const counted = [
      payload,
      user,
      'download-presentation',
      [
        { planId: plan.id, lessonKey: 'ares:L1' },
        { planId: plan.id, lessonKey: 'ares:L2' },
      ],
    ]
    expect(vi.mocked(countUsage).mock.calls).toEqual([counted])
    await expect(planDecksDownloadedEndpoint.handler(request(query))).rejects.toMatchObject({
      status: 404,
    })
    expect(countUsage).toHaveBeenCalledTimes(1)

    // A second download is counted too.
    await planDecksDownloadedEndpoint.handler(request((await getZip()).query))
    expect(vi.mocked(countUsage).mock.calls).toEqual([counted, counted])
  })

  it.each([
    ['added', decks.slice(0, 1), decks, ['ares:L1']],
    ['removed', decks, decks.slice(0, 1), ['ares:L1', 'ares:L2']],
    ['all removed', decks, [], ['ares:L1', 'ares:L2']],
  ])(
    'counts the lessons in the ZIP that was sent when presentations are %s before the report',
    async (_change, sent, now, lessonKeys) => {
      shown = sent
      const { query } = await getZip()
      shown = now
      expect((await planDecksDownloadedEndpoint.handler(request(query))).status).toBe(204)
      expect(countUsage).toHaveBeenCalledExactlyOnceWith(
        payload,
        user,
        'download-presentation',
        lessonKeys.map((lessonKey) => ({ planId: plan.id, lessonKey })),
      )
    },
  )

  it('refuses a report without a download, for another plan version or by someone else', async () => {
    const { query } = await getZip()
    for (const req of [
      request({}),
      request({ download: 'unknown' }),
      request(query, user, 55),
      request(query, { ...user, id: 99 }),
    ]) {
      await expect(planDecksDownloadedEndpoint.handler(req)).rejects.toMatchObject({ status: 404 })
    }
    expect(countUsage).not.toHaveBeenCalled()
  })

  it('counts nothing when the server has sent the whole ZIP', async () => {
    const { stream, reader } = await getZip()
    stream.end('tail')
    expect(await reader.read()).toEqual({ value: new Uint8Array(Buffer.from('tail')), done: false })
    expect((await reader.read()).done).toBe(true)
    expect(countUsage).not.toHaveBeenCalled()
  })

  it('counts nothing when the response is cancelled part-way', async () => {
    const { stream, reader } = await getZip()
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
