/**
 * Issues 1177 and 1284: an upload can give a saved version its lesson IDs, which add notes to its files,
 * and its document IDs, which the files carry.
 * From that commit on, no reader may get a file made without them, whether or not the old files have
 * been cleaned up yet: Classroom Navigator keeps what it gets under the new tag for good. Runs the
 * real endpoints and the real file cache over a faked `payload`.
 */
import type { Endpoint, PayloadRequest } from 'payload'
import { beforeEach, expect, it, vi } from 'vitest'

import { isolateArtifactCache } from '../helpers/offlineLinkExport'

const prepareVersionExport = vi.hoisted(() => vi.fn())
vi.mock('../../src/lib/catalogueDeliverables', () => ({
  readCatalogueDeliverables: async (_payload: unknown, ids: number[]) =>
    new Map(ids.map((id) => [id, ['lessonSequence']])),
}))
vi.mock('../../src/jobs/generateVersionArtifact', async (load) => ({
  ...(await load<typeof import('../../src/jobs/generateVersionArtifact')>()),
  latestExportFailureAt: async () => null,
}))
vi.mock('../../src/endpoints/exportVersion', async (load) => ({
  ...(await load<typeof import('../../src/endpoints/exportVersion')>()),
  prepareVersionExport,
}))
vi.mock('../../src/lib/rateLimit', () => ({ consumeRateLimit: async () => ({ ok: true }) }))
vi.mock('../../src/lib/usageCounts', async (load) => ({
  ...(await load<typeof import('../../src/lib/usageCounts')>()),
  countUsage: vi.fn(),
}))

isolateArtifactCache()

const unitId = 'ARES-U-00001177'
const IDS = { documents: { LessonSequence: 'ARES-D-00001177' } }
/** The IDs saved in the META of version 2. */
let ids: object | undefined
/** Runs once, right after the next read of the IDs. */
let afterRead: (() => void) | undefined

const version = {
  id: 2,
  semver: '1.0.0',
  lessonPlan: 1,
  title: 'Indices',
  meta: { substrand_id: '1.2', filePrefix: 'Indices' },
  lessons: [{ id: 'row', number: 1, title: 'Lesson 1', lessonId: 'ARES-L-00001177' }],
}
const plan = { id: 1, aresUnitId: unitId, officialVersion: 2, subjectGrade: 9 }
const rows: Record<string, unknown[]> = {
  'lesson-plans': [plan],
  'subject-grades': [{ id: 9, grade: 10, subject: { name: 'Mathematics' } }],
}
/** As the collection does, hide the document IDs unless they are asked for. */
const readVersion = (showHiddenFields?: boolean) => {
  if (!showHiddenFields) return version
  const row = { ...version, meta: { ...version.meta, ...ids } }
  afterRead?.()
  afterRead = undefined
  return row
}
type Read = { collection: string; showHiddenFields?: boolean }
const payload = {
  logger: { error: vi.fn(), warn: vi.fn() },
  // Saving the IDs writes the version's row, which the list's mark is made from.
  db: { drizzle: { execute: async () => ({ rows: [{ mark: JSON.stringify(ids) }] }) } },
  find: async ({ collection, showHiddenFields }: Read) => ({
    docs:
      collection === 'lesson-bundle-versions'
        ? [readVersion(showHiddenFields)]
        : (rows[collection] ?? []),
  }),
  findByID: async ({ collection, showHiddenFields }: Read) =>
    collection === 'lesson-bundle-versions' ? readVersion(showHiddenFields) : plan,
}

function call(endpoint: Endpoint, search = '') {
  return endpoint.handler({
    user: { collection: 'users', id: 1, _verified: true },
    headers: new Headers(),
    url: `http://school.test/${search}`,
    query: Object.fromEntries(new URLSearchParams(search)),
    routeParams: { id: '2', unitId, document: 'lessonSequence' },
    payload,
  } as unknown as PayloadRequest)
}
async function classroom(path: 'CLASSROOM_CURRENT_PATH' | 'CLASSROOM_DOCUMENT_PATH', search = '') {
  const { classroomContentEndpoints } = await import('../../src/endpoints/classroomContent')
  const paths = await import('../../src/lib/classroomManager')
  return call(
    classroomContentEndpoints.find((entry) => entry.path === paths[path])!,
    search,
  )
}
const listedTag = async () => {
  const body = await (await classroom('CLASSROOM_CURRENT_PATH')).json()
  return body.units[0].lessonPlan.tag as string
}
const file = () => classroom('CLASSROOM_DOCUMENT_PATH', '?format=docx')

/** What a render of the version as it was at that moment stores. */
async function publish(saved: object | undefined, bytes: string) {
  const { produceArtifacts, versionScope } = await import('../../src/generator/exportArtifacts')
  const spec = { scope: versionScope(2, saved as never), kind: 'docx' } as const
  const generated = { lessonSequence: Buffer.from(bytes) } as never
  await produceArtifacts(spec, generated, 'Indices', async (docx) => docx)
}

beforeEach(() => {
  ids = undefined
  afterRead = undefined
  vi.clearAllMocks()
})

it.each([
  ['document', undefined, IDS],
  ['unit and lesson', undefined, { unitId }],
  ['document, after the unit and lesson', { unitId }, { unitId, ...IDS }],
])(
  'never serves a file made without the %s IDs once the version has them',
  async (_, had, given) => {
    ids = had
    await publish(had, 'without IDs')
    const oldTag = await listedTag()
    expect(oldTag).toMatch(/^"lp-[0-9a-f]{64}"$/)
    const before = await file()
    expect(before.headers.get('etag')).toBe(oldTag)
    expect(await before.text()).toBe('without IDs')

    // Committed, and the old files are still there.
    ids = given
    const newTag = await listedTag()
    expect(newTag).not.toBe(oldTag)
    expect((await file()).status).toBe(202)
    expect(prepareVersionExport).toHaveBeenCalledWith(expect.anything(), 2, 'docx')
    // A render that read the version before the commit finishes only now.
    await publish(had, 'without IDs, late')
    expect((await file()).status).toBe(202)

    await publish(given, 'with IDs')
    const after = await file()
    expect(after.headers.get('etag')).toBe(newTag)
    expect(await after.text()).toBe('with IDs')
  },
)

it('gives the old tag with the old file when the IDs arrive during the download', async () => {
  await publish(undefined, 'without IDs')
  await publish(IDS, 'with IDs')
  const oldTag = await listedTag()
  afterRead = () => (ids = IDS)
  const response = await file()
  expect(ids).toBe(IDS)
  expect(response.headers.get('etag')).toBe(oldTag)
  expect(await response.text()).toBe('without IDs')
  expect(await listedTag()).not.toBe(oldTag)
})

it('asks for the files to be prepared again on the lesson page too', async () => {
  const { exportVersionDocEndpoint, exportVersionEndpoint } =
    await import('../../src/endpoints/exportVersion')
  const search = '?doc=lessonSequence&as=docx'
  await publish(undefined, 'without IDs')
  expect(await (await call(exportVersionDocEndpoint, search)).text()).toBe('without IDs')
  expect((await call(exportVersionEndpoint, search)).status).toBe(200)

  ids = { documents: { LessonSequence: 'ARES-D-00001178' } }
  expect((await call(exportVersionDocEndpoint, search)).status).toBe(409)
  expect((await call(exportVersionEndpoint, search)).status).toBe(409)
  await publish(ids, 'with IDs')
  expect(await (await call(exportVersionDocEndpoint, search)).text()).toBe('with IDs')
})
