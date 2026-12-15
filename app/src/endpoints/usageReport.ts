import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { canReadUsageCounts, staffUser } from '../access'
import { readUsageReport, readWeeklyCountsCsv } from '../lib/usageReport'
import { REPORT_PERIODS } from '../lib/usageReportPeriods'

function usageReader(req: PayloadRequest) {
  const user = staffUser(req.user)
  if (!user) throw new APIError('Unauthorized', 401)
  if (!canReadUsageCounts(user)) throw new APIError('Forbidden', 403)
  return user
}

const noCache = { 'Cache-Control': 'private, no-store' }

// Payload's list API serves weekly rows. Manage needs their period totals, plus the current
// Official lessons behind the unused list, in one round trip.
export const usageReportEndpoint: Endpoint = {
  path: '/usage-report',
  method: 'get',
  handler: async (req) => {
    const user = usageReader(req)
    const choice = new URL(req.url ?? '', 'http://localhost').searchParams.get('period') ?? 'term'
    const period = REPORT_PERIODS.find((entry) => entry === choice)
    if (!period) throw new APIError('Usage period not found.', 404)
    return Response.json(await readUsageReport(req, user, period), { headers: noCache })
  },
}

// Payload delivers the same readable rows as JSON, so the download only adds CSV formatting.
export const usageCsvEndpoint: Endpoint = {
  path: '/usage-counts.csv',
  method: 'get',
  handler: async (req) => {
    usageReader(req)
    return new Response(await readWeeklyCountsCsv(req), {
      headers: {
        ...noCache,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="usage-weekly-counts.csv"',
      },
    })
  },
}
