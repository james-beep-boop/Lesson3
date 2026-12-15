import type { PayloadRequest, Where } from 'payload'

import { isSiteAdmin, subjectGradeIdsByRole } from '../access'
import type { UsageCount, User } from '../payload-types'
import { lessonAttachmentSelect, lessonKeysAt } from './derivedLessonEffects'
import { relId, distinctIds } from './relId'
import { lessonDisplayName } from './substrand'
import { nairobiDay, readTermsInUse } from './termDates'
import { planKeyOf, USAGE_ACTIONS, type UsageAction } from './usageCounts'
import { hasUsageData, usageReportPeriods, type ReportPeriod } from './usageReportPeriods'

type Counts = Partial<Record<UsageAction, number>> & { 'unique-users'?: number }
type UnusedPlan = {
  id: number
  title: string
  subjectGrade: number
  lessons: { number: number; title: string; opened: boolean }[]
}
type UnusedCounts = { total: number; unused: number; opened: number }
export type UsageBlock = {
  id: number | null
  title: string
  yours: boolean
  counts: (Counts | null)[]
  notUsed: UnusedCounts | null
}
export type UsageReport = ReturnType<typeof usageReportPeriods> & {
  siteAdmin: boolean
  school: UsageBlock
  subjects: UsageBlock[]
  unusedPlans: UnusedPlan[]
}

const countSelect = {
  week: true,
  action: true,
  periodKind: true,
  periodStart: true,
  subjectGrade: true,
  planKey: true,
  lessonKey: true,
  count: true,
} as const
type UsageRow = Pick<UsageCount, keyof typeof countSelect>

const allRows = { depth: 0, pagination: false, overrideAccess: false } as const

function countWhere(period: ReportPeriod, columns: UsageReport['columns']): Where {
  const where: Where[] = [{ action: { equals: 'counting-started' } }]
  for (const { firstWeek, lastWeek, uniqueStart } of columns) {
    if (lastWeek == null) continue
    where.push({
      action: { in: [...USAGE_ACTIONS] },
      week: { less_than_equal: lastWeek, ...(firstWeek && { greater_than_equal: firstWeek }) },
    })
    if (uniqueStart) {
      where.push({
        periodKind: { equals: period },
        periodStart: { equals: uniqueStart },
        week: { less_than_equal: lastWeek },
        action: { in: ['unique-users', 'unique-users-so-far'] },
      })
    }
  }
  return { or: where }
}

type PlanActivity = { wholePlanUsed: boolean; used: Set<string>; opened: Set<string> }

const planScope = (grade: number, plan: string) => `${grade}:${plan}`

function addLessonActivity(index: Map<string, PlanActivity>, row: UsageRow) {
  const { subjectGrade, planKey, lessonKey, action } = row
  if (subjectGrade == null || !planKey || row.count <= 0) return
  const used = action.startsWith('download-') || action === 'emailed'
  const opened = action === 'lesson-opened'
  const wholePlanUsed =
    action === 'download-word' || action === 'download-pdf' || (action === 'emailed' && !lessonKey)
  if (!wholePlanUsed && !(lessonKey && (used || opened))) return
  const key = planScope(subjectGrade, planKey)
  let activity = index.get(key)
  if (!activity) {
    activity = { wholePlanUsed: false, used: new Set(), opened: new Set() }
    index.set(key, activity)
  }
  if (wholePlanUsed) activity.wholePlanUsed = true
  if (lessonKey && used) activity.used.add(lessonKey)
  if (lessonKey && opened) activity.opened.add(lessonKey)
}

async function unusedLessons(
  req: PayloadRequest,
  activity: Map<string, PlanActivity>,
  school: UsageBlock,
  subjects: Map<number, UsageBlock>,
): Promise<UnusedPlan[]> {
  const { docs: plans } = await req.payload.find({
    ...allRows,
    req,
    collection: 'lesson-plans',
    where: { officialVersion: { exists: true } },
    select: { officialVersion: true, subjectGrade: true, aresUnitId: true, title: true },
    sort: ['title', 'id'],
  })
  const officialIds = distinctIds(plans.map((plan) => relId(plan.officialVersion)))
  if (!officialIds.length) return []
  const { docs: versions } = await req.payload.find({
    ...allRows,
    req,
    collection: 'lesson-bundle-versions',
    where: { id: { in: officialIds } },
    select: { ...lessonAttachmentSelect, meta: { substrand_name: true } },
  })
  const byId = new Map(versions.map((version) => [version.id, version]))
  const result: UnusedPlan[] = []
  for (const plan of plans) {
    const subjectGrade = relId(plan.subjectGrade)
    const version = byId.get(relId(plan.officialVersion) ?? 0)
    if (subjectGrade == null || !version?.lessons?.length) continue
    const seen = activity.get(planScope(subjectGrade, planKeyOf(plan)))
    const lessons: UnusedPlan['lessons'] = []
    if (!seen?.wholePlanUsed) {
      version.lessons.forEach((lesson, index) => {
        const keys = lessonKeysAt(version, index)
        if (keys.some((key) => seen?.used.has(key))) return
        lessons.push({
          number: lesson.number ?? index + 1,
          title: lesson.title?.trim() || 'Untitled',
          opened: keys.some((key) => seen?.opened.has(key)),
        })
      })
    }
    const opened = lessons.filter((lesson) => lesson.opened).length
    for (const block of [school, subjects.get(subjectGrade)]) {
      if (!block?.notUsed) continue
      block.notUsed.total += version.lessons.length
      block.notUsed.unused += lessons.length
      block.notUsed.opened += opened
    }
    if (lessons.length) {
      result.push({
        id: plan.id,
        title: lessonDisplayName(version.meta?.substrand_name, plan.title),
        subjectGrade,
        lessons,
      })
    }
  }
  return result
}

export async function readUsageReport(
  req: PayloadRequest,
  user: User,
  period: ReportPeriod,
  now = new Date(),
): Promise<UsageReport> {
  const today = nairobiDay(now)
  const terms = period === 'term' ? await readTermsInUse(req.payload) : []
  const windows = usageReportPeriods(period, today, terms)
  const [{ docs: rows }, { docs: grades }] = await Promise.all([
    req.payload.find({
      ...allRows,
      req,
      collection: 'usage-counts',
      select: countSelect,
      where: countWhere(period, windows.columns),
    }),
    req.payload.find({
      ...allRows,
      req,
      collection: 'subject-grades',
      select: { displayName: true },
      sort: ['displayName', 'id'],
    }),
  ])
  const started = rows.find((row) => row.action === 'counting-started')?.week
  const view = period === 'all' ? usageReportPeriods(period, today, terms, started) : windows
  const available = view.columns.map((column) => hasUsageData(column, started))
  const siteAdmin = isSiteAdmin(user)
  const yours = new Set(subjectGradeIdsByRole(user, ['subjectAdmin']))
  const block = (id: number | null, title: string): UsageBlock => ({
    id,
    title,
    yours: !siteAdmin && id != null && yours.has(id),
    counts: available.map((counted) => (counted ? {} : null)),
    notUsed: available[0] ? { total: 0, unused: 0, opened: 0 } : null,
  })
  const school = block(null, 'Whole school')
  const subjects = grades.map(({ id, displayName }) =>
    block(id, displayName || `Subject grade ${id}`),
  )
  const byGrade = new Map(subjects.map((subject, index) => [grades[index]!.id, subject]))
  const activity = new Map<string, PlanActivity>()
  // Keep the newest snapshot up to each cutoff. On Monday, for example, this week's first year
  // snapshot has yet to run, but last week's year-to-date number still describes everyone counted.
  const latest = new Map<Counts, UsageRow>()
  for (const row of rows) {
    const { action } = row
    if (action === 'counting-started' || (started && row.week < started)) continue
    const subject = row.subjectGrade == null ? undefined : byGrade.get(row.subjectGrade)
    view.columns.forEach(({ firstWeek, lastWeek, uniqueStart }, i) => {
      if (!available[i] || !firstWeek || !lastWeek || row.week > lastWeek) return
      if (action === 'unique-users' || action === 'unique-users-so-far') {
        if (row.periodKind !== period || row.periodStart !== uniqueStart) return
        const counts = (row.subjectGrade == null ? school : subject)?.counts[i]
        if (!counts) return
        const previous = latest.get(counts)
        if (
          !previous ||
          row.week > previous.week ||
          (row.week === previous.week && action === 'unique-users')
        ) {
          latest.set(counts, row)
          counts['unique-users'] = row.count
        }
        return
      }
      if (row.week < firstWeek) return
      for (const counts of [school.counts[i], subject?.counts[i]]) {
        if (counts) counts[action] = (counts[action] ?? 0) + row.count
      }
      if (i === 0) addLessonActivity(activity, row)
    })
  }
  const unusedPlans = available[0] ? await unusedLessons(req, activity, school, byGrade) : []
  return { ...view, siteAdmin, school, subjects, unusedPlans }
}

export async function readWeeklyCountsCsv(req: PayloadRequest): Promise<string> {
  const { docs } = await req.payload.find({
    ...allRows,
    req,
    collection: 'usage-counts',
    select: countSelect,
    sort: ['week', 'id'],
  })
  const cell = (value: string | number | null | undefined) => {
    if (value == null) return ''
    if (typeof value === 'number') return String(value)
    // Quote CSV metacharacters and keep a spreadsheet from evaluating a stored string as a formula.
    const safe = /^[\s]*[=+@-]/.test(value) ? `'${value}` : value
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
  }
  const headers = Object.keys(countSelect) as (keyof typeof countSelect)[]
  const rows = docs.map((row) => headers.map((key) => cell(row[key])).join(','))
  return [headers.join(','), ...rows, ''].join('\r\n')
}
