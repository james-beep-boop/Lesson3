/**
 * The export endpoints read only the version fields they use (issue 963).
 *
 * A lesson bundle version carries the whole lesson bundle in nested tables, and the export status poll
 * runs every 1.5 s while an export is prepared, so its read must not fetch `lessons` and the other
 * content groups. Every export handler, and the email-a-doc endpoint, reads the version through
 * `authorizeVersionExportRequest`; this pins its `select` and that the status path uses it. That the
 * fields come back the same from a real database is `tests/int/narrowVersionReads.int.spec.ts`.
 *
 * Fully faked `payload` (no DB, no Payload boot), so it runs in `test:unit`.
 */
import { describe, expect, it, vi } from 'vitest'

import { authorizeVersionExportRequest } from '../../src/endpoints/exportAuth.js'
import { exportVersionStatusEndpoint } from '../../src/endpoints/exportVersion.js'

/** An id no artifact cache holds, so the status poll goes on to look for its job. */
const VERSION_ID = 963_000_963

function fakeReq(path: string) {
  const findByID = vi.fn(async (args: { collection: string }) => {
    if (args.collection === 'lesson-bundle-versions') {
      if ('showHiddenFields' in args) return { id: VERSION_ID, meta: {} }
      return { id: VERSION_ID, lessonPlan: 5, meta: { filePrefix: 'Bio_12' } }
    }
    throw Object.assign(new Error('Not Found'), { status: 404 })
  })
  const req = {
    url: `http://localhost/api/lesson-bundle-versions/${VERSION_ID}${path}`,
    routeParams: { id: String(VERSION_ID) },
    query: { jobId: '1' },
    user: { id: 1, collection: 'users' },
    payload: { findByID },
  }
  return { req: req as never, findByID }
}

const versionReads = (findByID: ReturnType<typeof fakeReq>['findByID']) =>
  findByID.mock.calls
    .map(([args]) => args as { collection: string; select?: unknown; overrideAccess?: boolean })
    .filter((args) => args.collection === 'lesson-bundle-versions')

describe('export version reads', () => {
  it('the status poll reads the plan, the file prefix and the id, never the lessons', async () => {
    const { req, findByID } = fakeReq('/export/status?jobId=1&as=pdf')
    const res = await exportVersionStatusEndpoint.handler(req)
    expect(res.status).toBe(404) // no such job: the read below is what this test is about

    const reads = versionReads(findByID)
    expect(reads).toHaveLength(2)
    expect(reads[0]).toMatchObject({ overrideAccess: false, user: { id: 1 } })
    expect(reads[0].select).toEqual({ lessonPlan: true, meta: { filePrefix: true } })
    // The unit ID (issue 1284) and the document IDs (issue 1177), which are hidden from the caller, name
    // the cached files.
    expect(reads[1].select).toEqual({ meta: { unitId: true, documents: true } })
  })

  it('is the one read every export and email handler shares', async () => {
    const { req, findByID } = fakeReq('/export?as=docx')
    const { version, spec } = await authorizeVersionExportRequest(req)
    expect(version).toEqual({ id: VERSION_ID, lessonPlan: 5, meta: { filePrefix: 'Bio_12' } })
    expect(spec.kind).toBe('docx')
    expect(versionReads(findByID)[0].select).not.toHaveProperty('lessons')
  })
})
