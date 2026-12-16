import type { PayloadRequest, Where } from 'payload'

import { isSiteAdmin, subjectGradeIdsByRole } from '../access'
import type { UsageCount, User } from '../payload-types'
import { lessonAttachmentSelect, lessonKeysAt } from './derivedLessonEffects'
import { relId, distinctIds } from './relId'
import { lessonDisplayName } from './substrand'
import { nairobiDay, readTermsInUse, termWeeks } from './termDates'
import { planKeyOf, USAGE_ACTIONS, type UsageAction } from './usageCounts'
import { hasUsageData, usageReportPeriods, type ReportPeriod } from './usageReportPeriods'
import {
  unusedLessonLabel,
  unusedPlansFor,
  usageBlockGroups,
  usageTableCount,
  usageTableGroups,
} from './usageReportTable'

type Counts = Partial<Record<UsageAction, number>> & { 'unique-users'?: number }
type UnusedPlan = {
  id: number
  title: string
  subjectGrade: number
  lessons: { number: number; title: string; opened: boolean; timesOpened: number }[]
}
/** An Official lesson downloaded or emailed in the period's first column, for the charts. */
export type UsedLesson = {
  plan: number
  planTitle: string
  subjectGrade: number
  number: number
  title: string
  downloaded: number
  emailed: number
}
type UnusedCounts = { total: number; unused: number; opened: number }
/**
 * A column's numbers week by week (`UsageReport.weeks`), for the charts. Null for a week before
 * counting began (no data, unlike a counted 0), as the table's dash.
 */
export type WeekSeries = {
  /** Lessons opened. */
  opened: (number | null)[]
  /** Every `download-*` action (the table's download rows; emails are not downloads). */
  downloads: (number | null)[]
  /**
   * Unique users so far in the period at the end of each week: the newest number stored up to that
   * week, else 0, read as the table reads its column.
   */
  unique: (number | null)[]
}
export type UsageBlock = {
  id: number | null
  title: string
  yours: boolean
  counts: (Counts | null)[]
  weekly: (WeekSeries | null)[]
  notUsed: UnusedCounts | null
}
export type UsageReport = ReturnType<typeof usageReportPeriods> & {
  siteAdmin: boolean
  /** Each column's Mondays, first to last; empty for a column with no counts. */
  weeks: string[][]
  school: UsageBlock
  subjects: UsageBlock[]
  unusedPlans: UnusedPlan[]
  usedLessons: UsedLesson[]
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

/** Times each lesson key was downloaded, emailed or opened in a plan. */
type PlanActivity = {
  wholePlanUsed: boolean
  downloaded: Map<string, number>
  emailed: Map<string, number>
  opened: Map<string, number>
}

const planScope = (grade: number, plan: string) => `${grade}:${plan}`

/** The table's "Downloaded or emailed" group. */
const isUse = (action: string) => action.startsWith('download-') || action === 'emailed'

const add = (counts: Map<string, number>, key: string, count: number) =>
  counts.set(key, (counts.get(key) ?? 0) + count)

function addLessonActivity(index: Map<string, PlanActivity>, row: UsageRow) {
  const { subjectGrade, planKey, lessonKey, action } = row
  if (subjectGrade == null || !planKey || row.count <= 0) return
  const used = isUse(action)
  const opened = action === 'lesson-opened'
  const wholePlanUsed =
    action === 'download-word' || action === 'download-pdf' || (action === 'emailed' && !lessonKey)
  if (!wholePlanUsed && !(lessonKey && (used || opened))) return
  const key = planScope(subjectGrade, planKey)
  let activity = index.get(key)
  if (!activity) {
    activity = {
      wholePlanUsed: false,
      downloaded: new Map(),
      emailed: new Map(),
      opened: new Map(),
    }
    index.set(key, activity)
  }
  if (wholePlanUsed) activity.wholePlanUsed = true
  if (!lessonKey) return
  if (opened) add(activity.opened, lessonKey, row.count)
  else if (action === 'emailed') add(activity.emailed, lessonKey, row.count)
  else if (used) add(activity.downloaded, lessonKey, row.count)
}

async function unusedLessons(
  req: PayloadRequest,
  activity: Map<string, PlanActivity>,
  school: UsageBlock,
  subjects: Map<number, UsageBlock>,
): Promise<Pick<UsageReport, 'unusedPlans' | 'usedLessons'>> {
  const { docs: plans } = await req.payload.find({
    ...allRows,
    req,
    collection: 'lesson-plans',
    where: { officialVersion: { exists: true } },
    select: { officialVersion: true, subjectGrade: true, aresUnitId: true, title: true },
    sort: ['title', 'id'],
  })
  const officialIds = distinctIds(plans.map((plan) => relId(plan.officialVersion)))
  if (!officialIds.length) return { unusedPlans: [], usedLessons: [] }
  const { docs: versions } = await req.payload.find({
    ...allRows,
    req,
    collection: 'lesson-bundle-versions',
    where: { id: { in: officialIds } },
    select: { ...lessonAttachmentSelect, meta: { substrand_name: true } },
  })
  const byId = new Map(versions.map((version) => [version.id, version]))
  const result: UnusedPlan[] = []
  const usedLessons: UsedLesson[] = []
  for (const plan of plans) {
    const subjectGrade = relId(plan.subjectGrade)
    const version = byId.get(relId(plan.officialVersion) ?? 0)
    if (subjectGrade == null || !version?.lessons?.length) continue
    const seen = activity.get(planScope(subjectGrade, planKeyOf(plan)))
    const planTitle = lessonDisplayName(version.meta?.substrand_name, plan.title)
    const lessons: UnusedPlan['lessons'] = []
    version.lessons.forEach((lesson, index) => {
      const keys = lessonKeysAt(version, index)
      const times = (counts: Map<string, number> | undefined) =>
        keys.reduce((sum, key) => sum + (counts?.get(key) ?? 0), 0)
      const [downloaded, emailed, timesOpened] = [
        seen?.downloaded,
        seen?.emailed,
        seen?.opened,
      ].map(times) as [number, number, number]
      const number = lesson.number ?? index + 1
      const title = lesson.title?.trim() || 'Untitled'
      if (downloaded + emailed > 0) {
        usedLessons.push({
          plan: plan.id,
          planTitle,
          subjectGrade,
          number,
          title,
          downloaded,
          emailed,
        })
      } else if (!seen?.wholePlanUsed) {
        lessons.push({ number, title, opened: timesOpened > 0, timesOpened })
      }
    })
    const opened = lessons.filter((lesson) => lesson.opened).length
    for (const block of [school, subjects.get(subjectGrade)]) {
      if (!block?.notUsed) continue
      block.notUsed.total += version.lessons.length
      block.notUsed.unused += lessons.length
      block.notUsed.opened += opened
    }
    if (lessons.length) {
      result.push({ id: plan.id, title: planTitle, subjectGrade, lessons })
    }
  }
  return { unusedPlans: result, usedLessons }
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
  const weeks = view.columns.map(({ firstWeek, lastWeek }, i) =>
    available[i] && firstWeek && lastWeek ? termWeeks({ start: firstWeek, end: lastWeek }) : [],
  )
  const weekIndex = weeks.map((list) => new Map(list.map((week, w) => [week, w])))
  const siteAdmin = isSiteAdmin(user)
  const yours = new Set(subjectGradeIdsByRole(user, ['subjectAdmin']))
  const block = (id: number | null, title: string): UsageBlock => ({
    id,
    title,
    yours: !siteAdmin && id != null && yours.has(id),
    counts: available.map((counted) => (counted ? {} : null)),
    weekly: weeks.map((list, i) => {
      if (!available[i]) return null
      const zero = () => list.map((week) => (started && week >= started ? 0 : null))
      return { opened: zero(), downloads: zero(), unique: list.map(() => null) }
    }),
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
      const w = weekIndex[i]!.get(row.week)
      if (action === 'unique-users' || action === 'unique-users-so-far') {
        if (row.periodKind !== period || row.periodStart !== uniqueStart) return
        const owner = row.subjectGrade == null ? school : subject
        const counts = owner?.counts[i]
        if (!counts) return
        const unique = owner?.weekly[i]?.unique
        // The final number wins over a so-far number for the same week, as in the table.
        if (unique && w != null && (unique[w] == null || action === 'unique-users')) {
          unique[w] = row.count
        }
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
      for (const owner of [school, subject]) {
        const counts = owner?.counts[i]
        if (counts) counts[action] = (counts[action] ?? 0) + row.count
        const series = w == null ? undefined : owner?.weekly[i]
        if (series && action === 'lesson-opened') series.opened[w!]! += row.count
        if (series && action.startsWith('download-')) series.downloads[w!]! += row.count
      }
      if (i === 0) addLessonActivity(activity, row)
    })
  }
  // A counted week with no number of its own shows the newest one before it, else 0, as the
  // table's column does. A week before counting began stays empty; all time has no number (a dash).
  for (const owner of period === 'all' ? [] : [school, ...subjects]) {
    for (const series of owner.weekly) {
      series?.unique.forEach((count, w, unique) => {
        if (count == null && series.opened[w] != null) unique[w] = unique[w - 1] ?? 0
      })
    }
  }
  const lessons = available[0]
    ? await unusedLessons(req, activity, school, byGrade)
    : { unusedPlans: [], usedLessons: [] }
  return { ...view, siteAdmin, weeks, school, subjects, ...lessons }
}

function csvCell(value: string | number | null): string {
  if (value == null) return ''
  if (typeof value === 'number') return String(value)
  // Quote CSV metacharacters and keep a spreadsheet from evaluating a stored string as a formula.
  const safe = /^\s*[=+@-]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

export function usageReportCsv(report: UsageReport, period: ReportPeriod): string {
  const { primary, otherSubjects } = usageBlockGroups(report)
  const blocks = [...primary, ...otherSubjects]
  const rows: (string | number | null)[][] = [
    ['Block', 'Count', ...report.columns.map(({ label, coverage }) => `${label} (${coverage})`)],
  ]
  if (report.columns.length) {
    for (const block of blocks) {
      for (const { rows: metrics } of usageTableGroups(block)) {
        for (const [action, label] of metrics) {
          rows.push([
            block.title,
            label,
            ...block.counts.map((counts) => usageTableCount(counts, action, period)),
          ])
        }
      }
    }
  }
  rows.push([], ['Not used'], ['Block', 'Plan', 'Lesson', 'Opened but not used'])
  for (const block of blocks) {
    for (const plan of unusedPlansFor(report, block)) {
      for (const lesson of plan.lessons) {
        rows.push([
          block.title,
          plan.title,
          unusedLessonLabel(lesson),
          lesson.opened ? 'Yes' : 'No',
        ])
      }
    }
  }
  return [...rows.map((row) => row.map(csvCell).join(',')), ''].join('\r\n')
}
