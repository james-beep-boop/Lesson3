import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { canReadUsageCounts, staffUser } from '../access'
import { PRODUCT_FILE_PREFIX } from '../lib/productName'
import { nairobiDay } from '../lib/termDates'
import { readUsageReport, usageReportCsv } from '../lib/usageReport'
import { REPORT_PERIODS } from '../lib/usageReportPeriods'

function usageReader(req: PayloadRequest) {
  const user = staffUser(req.user)
  if (!user) throw new APIError('Unauthorized', 401)
  if (!canReadUsageCounts(user)) throw new APIError('Forbidden', 403)
  return user
}

const noCache = { 'Cache-Control': 'private, no-store' }

function usagePeriod(req: PayloadRequest) {
  const choice = new URL(req.url ?? '', 'http://localhost').searchParams.get('period') ?? 'term'
  const period = REPORT_PERIODS.find((entry) => entry === choice)
  if (!period) throw new APIError('Usage period not found.', 404)
  return period
}

// Payload's list API serves weekly rows. Manage needs their period totals, plus the current
// Official lessons behind the unused list, in one round trip.
export const usageReportEndpoint: Endpoint = {
  path: '/usage-report',
  method: 'get',
  handler: async (req) => {
    const user = usageReader(req)
    const period = usagePeriod(req)
    return Response.json(await readUsageReport(req, user, period), { headers: noCache })
  },
}

// The CSV uses the same report and table rules as Manage.
export const usageCsvEndpoint: Endpoint = {
  path: '/usage-counts.csv',
  method: 'get',
  handler: async (req) => {
    const user = usageReader(req)
    const period = usagePeriod(req)
    const now = new Date()
    const report = await readUsageReport(req, user, period, now)
    return new Response(usageReportCsv(report, period), {
      headers: {
        ...noCache,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${PRODUCT_FILE_PREFIX}-usage-${period}-${nairobiDay(now)}.csv"`,
      },
    })
  },
}
