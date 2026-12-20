import { sql } from '@payloadcms/db-postgres'
import { Forbidden, type PayloadRequest } from 'payload'

import { canReadUsageCounts, isSiteAdmin, subjectGradeIdsByRole } from '../access'
import type { User } from '../payload-types'
import { lessonKeysAt, type DocumentSnapshot } from './derivedLessonEffects'
import { lessonDisplayName } from './substrand'
import { nairobiDay, readTermsInUse, termWeeks } from './termDates'
import { rowsOf, txDb } from './txDb'
import { planKeyOf, type UsageAction } from './usageCounts'
import { hasUsageData, usageReportPeriods, type ReportPeriod } from './usageReportPeriods'
import { readUsageRows, type CountedColumn, type UsageRows } from './usageReportRows'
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

const allRows = { depth: 0, pagination: false, overrideAccess: false } as const

/** Times each lesson key was downloaded, emailed or opened in a plan. */
export type PlanActivity = {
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

function addLessonActivity(index: Map<string, PlanActivity>, row: UsageRows['lessons'][number]) {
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

type OfficialUsagePlan = DocumentSnapshot & {
  id: number
  title: string
  subjectGrade: number
  aresUnitId?: string | null
  substrandName?: string | null
}

async function readOfficialUsagePlans(
  req: PayloadRequest,
  siteAdmin: boolean,
): Promise<OfficialUsagePlan[]> {
  // The report is administrator-gated and includes the whole school for both roles.
  // Payload's version list access reloads every Official pointer for a Subject Administrator,
  // then joins back to the plans. Read the current pointer and the needed fields in one
  // statement so a promotion cannot expose a former Official version in another subject-grade.
  const db = await txDb(req)
  return rowsOf(
    await db.execute(sql`
      SELECT p."id", p."title", p."subject_grade_id" AS "subjectGrade", p."ares_unit_id" AS "aresUnitId",
        v."meta_substrand_name" AS "substrandName",
        (
          SELECT json_agg(json_build_object('number', l."number", 'title', l."title",
                                            'lessonId', l."lesson_id") ORDER BY l."_order")
          FROM "lesson_bundle_versions_lessons" l
          WHERE l."_parent_id" = v."id"
        ) AS "lessons",
        array_agg(k."text" ORDER BY k."order") FILTER (WHERE k."id" IS NOT NULL) AS "lessonKeys"
      FROM "lesson_plans" p
      JOIN "lesson_bundle_versions" v ON v."id" = p."official_version_id"
        AND v."lesson_plan_id" = p."id"
      LEFT JOIN "lesson_bundle_versions_texts" k ON k."parent_id" = v."id" AND k."path" = 'lessonKeys'
      WHERE p."subject_grade_id" IS NOT NULL AND (${siteAdmin} OR v."replaced_at" IS NULL)
      GROUP BY p."id", v."id"
      ORDER BY p."title", p."id"
    `),
  ) as OfficialUsagePlan[]
}

export function summarizeUsageLessons(
  plans: OfficialUsagePlan[],
  activity: Map<string, PlanActivity>,
  school: UsageBlock,
  subjects: Map<number, UsageBlock>,
): Pick<UsageReport, 'unusedPlans' | 'usedLessons'> {
  const result: UnusedPlan[] = []
  const usedLessons: UsedLesson[] = []
  for (const plan of plans) {
    const { subjectGrade } = plan
    if (!plan.lessons?.length) continue
    const seen = activity.get(planScope(subjectGrade, planKeyOf(plan)))
    const planTitle = lessonDisplayName(plan.substrandName, plan.title)
    const lessons: UnusedPlan['lessons'] = []
    plan.lessons.forEach((lesson, index) => {
      const keys = lessonKeysAt(plan, index)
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
      block.notUsed.total += plan.lessons.length
      block.notUsed.unused += lessons.length
      block.notUsed.opened += opened
    }
    if (lessons.length) {
      result.push({ id: plan.id, title: planTitle, subjectGrade, lessons })
    }
  }
  return { unusedPlans: result, usedLessons }
}

/** The columns with counts: each from the later of its first week and the week counting began. */
function countedColumns(
  { columns }: ReturnType<typeof usageReportPeriods>,
  started: string,
): CountedColumn[] {
  return columns.flatMap((column, index) => {
    const { firstWeek, lastWeek, uniqueStart } = column
    if (!hasUsageData(column, started) || !firstWeek || !lastWeek) return []
    return [{ index, firstWeek: firstWeek < started ? started : firstWeek, lastWeek, uniqueStart }]
  })
}

export async function readUsageReport(
  req: PayloadRequest,
  user: User,
  period: ReportPeriod,
  now = new Date(),
): Promise<UsageReport> {
  // The counts are read with raw SQL, which skips the collection's read rule: check it here.
  if (!canReadUsageCounts(user)) throw new Forbidden(req.t)
  const today = nairobiDay(now)
  const terms = period === 'term' ? await readTermsInUse(req.payload) : []
  const columnsAt = (started?: string) => usageReportPeriods(period, today, terms, started)
  const [rows, { docs: grades }] = await Promise.all([
    readUsageRows(req.payload, period, (started) => countedColumns(columnsAt(started), started)),
    req.payload.find({
      ...allRows,
      req,
      collection: 'subject-grades',
      select: { displayName: true },
      sort: ['displayName', 'id'],
    }),
  ])
  const { started } = rows
  const view = columnsAt(started)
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
  const owners = (subjectGrade: number | null) =>
    subjectGrade == null ? [school] : [school, byGrade.get(subjectGrade)]
  for (const { column, subjectGrade, action, week, count } of rows.totals) {
    const w = weekIndex[column]!.get(week)
    for (const owner of owners(subjectGrade)) {
      const counts = owner?.counts[column]
      if (counts) counts[action] = (counts[action] ?? 0) + count
      const series = w == null ? undefined : owner?.weekly[column]
      if (series && action === 'lesson-opened') series.opened[w!]! += count
      if (series && action.startsWith('download-')) series.downloads[w!]! += count
    }
  }
  const activity = new Map<string, PlanActivity>()
  for (const row of rows.lessons) addLessonActivity(activity, row)
  // A column's number is the newest one up to its last week. On Monday, for example, this week's
  // first year snapshot has yet to run, but last week's year-to-date number still describes
  // everyone counted.
  for (const { column, subjectGrade, week, count, newest } of rows.unique) {
    const owner = subjectGrade == null ? school : byGrade.get(subjectGrade)
    const counts = owner?.counts[column]
    if (!counts) continue
    if (newest) counts['unique-users'] = count
    const unique = owner?.weekly[column]?.unique
    const w = weekIndex[column]!.get(week)
    if (unique && w != null) unique[w] = count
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
    ? summarizeUsageLessons(await readOfficialUsagePlans(req, siteAdmin), activity, school, byGrade)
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
