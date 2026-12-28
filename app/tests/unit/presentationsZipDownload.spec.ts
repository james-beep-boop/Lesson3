import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  downloadPlanDecksEndpoint,
  planDecksDownloadedEndpoint,
  preparePlanDecksEndpoint,
} from '../../src/endpoints/downloadPlanDecks'
import {
  DECK_RENDER_VERSION,
  deckArtifactKeys,
  deckVersionRenderer,
} from '../../src/decks/renderVersion'
import { artifactKey, hasArtifact, openArtifact } from '../../src/generator/artifactCache'
import { countUsage } from '../../src/lib/usageCounts'

vi.mock('../../src/decks/renderVersion', async (original) => ({
  ...(await original<typeof import('../../src/decks/renderVersion')>()),
  deckVersionRenderer: vi.fn(async () => ({ slidesScope: 'full renderer' })),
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
const documents = { Presentation: 'ARES-D-0000000A', TeacherNotes: 'ARES-D-0000000B' }
const versions = decks.map(({ id, officialVersion }) => ({
  id: officialVersion,
  deck: id,
  spec: {
    documents,
    hero: { art_id: 'cover' },
    slides: [{ blocks: [{ type: 'illustration', art_id: 'slide' }] }],
  },
  aids: [{ documentId: 'ARES-D-0000000C' }] as { documentId?: string }[],
  // Older layouts can omit the handout ID added later.
  aidsLayout: '{"aids":[{}]}',
}))
const pictures = [
  { id: 23, title: 'cover', lessonNumber: 1 },
  { id: 24, title: 'cover', lessonKey: 'ares:L1', lessonNumber: 2 },
  { id: 25, title: 'slide', lessonNumber: 1 },
  { id: 26, title: 'cover', lessonKey: 'ares:L1', lessonNumber: null },
]
/** The Official presentations now; a test may change them part-way through a download. */
let shown = decks
let readableVersions = versions
let storedVersions = versions
const payload = {
  logger: { warn: vi.fn() },
  findByID: vi.fn(
    async ({ collection, id }: { collection: string; id: number; select?: unknown }) =>
      collection === 'lesson-plans' ? plan : { ...planVersion, id },
  ),
  find: vi.fn(
    async ({
      collection,
      overrideAccess,
    }: {
      collection: string
      overrideAccess?: boolean
      where?: unknown
    }) => ({
      docs:
        collection === 'decks'
          ? shown
          : collection === 'supporting-files'
            ? pictures
            : overrideAccess
              ? storedVersions
              : readableVersions,
    }),
  ),
}

const request = (query: Record<string, string>, caller = user, id = planVersion.id) =>
  ({
    user: caller,
    payload,
    routeParams: { id: String(id) },
    query,
    headers: new Headers(),
  }) as never

function expectedZipKey(firstDocuments: typeof documents | undefined, lessons = [1, 2]) {
  const scopes = [
    deckArtifactKeys({
      versionId: 8,
      planVersionId: 5,
      lessonNumber: 1,
      documents: firstDocuments,
      pictures: [{ file: { id: 24 } }, { file: { id: 25 } }],
    }),
    deckArtifactKeys({
      versionId: 9,
      planVersionId: 5,
      lessonNumber: 2,
      documents,
      pictures: [{ file: null }, { file: null }],
    }),
  ].flatMap(({ slidesScope }, index) => (lessons.includes(index + 1) ? [slidesScope] : []))
  return artifactKey({
    scope: `deck-zip:${DECK_RENDER_VERSION}:plan-version:5:${scopes.join('|')}`,
    kind: 'zip',
    doc: 'presentations-pdf',
  })
}

async function getZip() {
  const stream = new PassThrough()
  vi.mocked(openArtifact).mockResolvedValueOnce({ stream, size: 8 })
  const response = await downloadPlanDecksEndpoint.handler(request({ as: 'pdf' }))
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
  readableVersions = versions
  storedVersions = versions
})

describe('presentation ZIP cache lookup', () => {
  it.each([true, false])(
    'uses the renderer key without full reads (complete IDs: %s)',
    async (complete) => {
      if (!complete) storedVersions = [{ ...versions[0]!, aids: [{}] }, versions[1]!]
      const key = expectedZipKey(complete ? documents : undefined)
      vi.mocked(hasArtifact).mockResolvedValueOnce(true)
      const ready = await preparePlanDecksEndpoint.handler(request({ as: 'pdf' }))
      expect(ready.headers.get('x-artifact-cache')).toBe('HIT')
      expect(hasArtifact).toHaveBeenCalledExactlyOnceWith(key)
      await getZip()
      expect(openArtifact).toHaveBeenCalledExactlyOnceWith(key)
      expect(deckVersionRenderer).not.toHaveBeenCalled()
      expect(
        payload.findByID.mock.calls
          .filter(([args]) => args.collection === 'lesson-bundle-versions')
          .every(([args]) => args.select),
      ).toBe(true)
    },
  )

  it.each([1, 2])('uses only the scope of readable Lesson %i', async (lesson) => {
    readableVersions = versions.slice(lesson - 1, lesson)
    const key = expectedZipKey(documents, [lesson])
    vi.mocked(hasArtifact).mockResolvedValueOnce(true)
    const ready = await preparePlanDecksEndpoint.handler(request({ as: 'pdf' }))
    expect(ready.headers.get('x-artifact-cache')).toBe('HIT')
    expect(hasArtifact).toHaveBeenCalledExactlyOnceWith(key)
    const { reader } = await getZip()
    await reader.cancel()
    expect(openArtifact).toHaveBeenCalledExactlyOnceWith(key)
    const storedReads = payload.find.mock.calls.filter(
      ([args]) => args.collection === 'deck-versions' && args.overrideAccess,
    )
    expect(storedReads.map(([args]) => args.where)).toEqual([
      { id: { in: [readableVersions[0]!.id] } },
      { id: { in: [readableVersions[0]!.id] } },
    ])
    expect(deckVersionRenderer).not.toHaveBeenCalled()
  })

  it('does not check the cache when no attached presentation version is readable', async () => {
    readableVersions = []
    for (const endpoint of [preparePlanDecksEndpoint, downloadPlanDecksEndpoint]) {
      await expect(endpoint.handler(request({ as: 'pdf' }))).rejects.toMatchObject({ status: 404 })
    }
    expect(hasArtifact).not.toHaveBeenCalled()
    expect(openArtifact).not.toHaveBeenCalled()
    expect(deckVersionRenderer).not.toHaveBeenCalled()
  })

  it.each([
    ['missing', versions.slice(1)],
    ['malformed', [{ ...versions[0]!, aidsLayout: '{' }, versions[1]!]],
  ])('uses the full renderer when a projected version is %s', async (_reason, stored) => {
    storedVersions = stored
    await getZip()
    expect(deckVersionRenderer).toHaveBeenCalledTimes(2)
    expect(openArtifact).toHaveBeenCalledExactlyOnceWith(
      artifactKey({
        scope: `deck-zip:${DECK_RENDER_VERSION}:plan-version:5:full renderer|full renderer`,
        kind: 'zip',
        doc: 'presentations-pdf',
      }),
    )
  })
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
