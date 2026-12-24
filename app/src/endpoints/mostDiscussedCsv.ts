import { APIError, type Endpoint } from 'payload'

import { normalizeAresSchoolCode } from '../lib/aresSchoolCode'
import { discussedView } from '../lib/mostDiscussed'
import { mostDiscussedCsv, mostDiscussedFilename } from '../lib/mostDiscussedCsv'
import { schoolNameForRender } from '../lib/systemFlags'
import { assertSiteAdmin } from './respond'

/**
 * GET /api/discussion-topics/most-discussed.csv — the Most discussed rows as a file, with the page's own
 * filters in the URL. Site Administrators only, forum ON (issue 1193). An endpoint, because Payload has
 * no grouped read (`lib/mostDiscussed.ts`).
 */
export const mostDiscussedCsvEndpoint: Endpoint = {
  path: '/most-discussed.csv',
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
    const view = discussedView(Object.fromEntries(searchParams))
    const csv = await mostDiscussedCsv(req.payload, req.user, view, school)
    if (csv === null) throw new APIError('Discussions are switched off.', 403)
    return new Response(csv, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${mostDiscussedFilename(school)}"`,
      },
    })
  },
}
