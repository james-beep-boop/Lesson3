import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  downloadPlanDecksEndpoint,
  planDecksDownloadedEndpoint,
  preparePlanDecksEndpoint,
} from '../../src/endpoints/downloadPlanDecks'
import { hasArtifact, openArtifact } from '../../src/generator/artifactCache'
import { countUsage } from '../../src/lib/usageCounts'

vi.mock('../../src/decks/renderVersion', () => ({
  DECK_RENDER_VERSION: 1,
  deckVersionRenderer: async () => ({ slidesScope: 'test' }),
}))
vi.mock('../../src/generator/artifactCache', async (original) => ({
  ...(await original<typeof import('../../src/generator/artifactCache')>()),
  hasArtifact: vi.fn(),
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

const request = (query: Record<string, string>, caller = user) =>
  ({ user: caller, payload, routeParams: { id: String(planVersion.id) }, query }) as never

/** Prepare the ZIP and return the query of the report address the page gets. */
async function prepareZip() {
  vi.mocked(hasArtifact).mockResolvedValueOnce(true)
  const response = await preparePlanDecksEndpoint.handler(request({ as: 'pptx' }))
  const { downloadedUrl } = (await response.json()) as { downloadedUrl: string }
  const { pathname, searchParams } = new URL(downloadedUrl, 'http://localhost')
  expect(pathname).toBe(`/api/lesson-plan-presentations/${planVersion.id}/downloaded`)
  return Object.fromEntries(searchParams)
}

async function getZip() {
  const stream = new PassThrough()
  vi.mocked(openArtifact).mockResolvedValueOnce({ stream, size: 8 })
  const response = await downloadPlanDecksEndpoint.handler(request({ as: 'pptx' }))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-length')).toBe('8')
  stream.write('head')
  const reader = response.body!.getReader()
  expect(await reader.read()).toEqual({ value: new Uint8Array(Buffer.from('head')), done: false })
  return { stream, reader }
}

beforeEach(() => vi.clearAllMocks())

describe('download all presentations Usage', () => {
  it('counts each lesson once when the page reports the download, and not again', async () => {
    const query = await prepareZip()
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
    await planDecksDownloadedEndpoint.handler(request(await prepareZip()))
    expect(vi.mocked(countUsage).mock.calls).toEqual([counted, counted])
  })

  it('refuses a report without a prepared download, of another format or by someone else', async () => {
    const query = await prepareZip()
    for (const req of [
      request({ as: 'pptx' }),
      request({ as: 'pptx', download: 'unknown' }),
      request({ ...query, as: 'pdf' }),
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
