import { APIError, type Endpoint, type Payload } from 'payload'

import { normalizeAresSchoolCode } from '../lib/aresSchoolCode'
import { csvFilename, type CsvSchool } from '../lib/countedCsv'
import type { SearchParams } from '../lib/countedLists'
import { discussedView } from '../lib/mostDiscussed'
import { mostDiscussedCsv } from '../lib/mostDiscussedCsv'
import { editedView } from '../lib/mostEdited'
import { mostEditedCsv } from '../lib/mostEditedCsv'
import { schoolNameForRender } from '../lib/systemFlags'
import { assertSiteAdmin } from './respond'

/**
 * GET /api/discussion-topics/<list>.csv — a counted list's rows as a file, with the page's own filters
 * in the URL. Site Administrators only. An endpoint, because Payload has no grouped read.
 */
const csvEndpoint = (
  list: string,
  build: (
    payload: Payload,
    user: unknown,
    params: SearchParams,
    school: CsvSchool,
  ) => Promise<string>,
): Endpoint => ({
  path: `/${list}.csv`,
  method: 'get',
  handler: async (req) => {
    assertSiteAdmin(req)
    const { searchParams } = new URL(req.url ?? '', 'http://localhost')
    const [name, { aresSchoolCode }] = await Promise.all([
      schoolNameForRender(req.payload),
      req.payload.findGlobal({
        slug: 'system-settings',
        depth: 0,
        overrideAccess: true,
        select: { aresSchoolCode: true },
        req,
      }),
    ])
    const school = { name, code: normalizeAresSchoolCode(aresSchoolCode) }
    const csv = await build(req.payload, req.user, Object.fromEntries(searchParams), school)
    return new Response(csv, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${csvFilename(list, school)}"`,
      },
    })
  },
})

/** Issue 1193. Refused while the forum is off, as its page is. */
export const mostDiscussedCsvEndpoint = csvEndpoint(
  'most-discussed',
  async (payload, user, params, school) => {
    const csv = await mostDiscussedCsv(payload, user, discussedView(params), school)
    if (csv === null) throw new APIError('Discussions are switched off.', 403)
    return csv
  },
)

/** Issue 1295. Works while the forum is off too, as its page does. */
export const mostEditedCsvEndpoint = csvEndpoint('most-edited', (payload, user, params, school) =>
  mostEditedCsv(payload, user, editedView(params), school),
)
