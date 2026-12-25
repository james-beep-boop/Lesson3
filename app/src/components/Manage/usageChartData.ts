import { plural } from '@/lib/plural'
import type { UsageBlock, UsageReport, WeekSeries } from '@/lib/usageReport'
import type { ReportPeriod } from '@/lib/usageReportPeriods'
import { usageBlockGroups } from '@/lib/usageReportTable'

/**
 * What the Usage panel's charts show, shaped from the same report as its tables (issue 880). Kept
 * apart from Chart.js so a unit test can check the charts' numbers against the tables'.
 */

/** Which block to chart, in the panel's order: yours, then the whole school, then the others. */
export function chartBlocks(report: UsageReport): UsageBlock[] {
  const { primary, otherSubjects } = usageBlockGroups(report)
  return [...primary, ...otherSubjects]
}

export const blockKey = (block: UsageBlock) => (block.id == null ? 'school' : String(block.id))

/** One column's weeks: `weeks` are the Mondays, so a tooltip can name each line's own week. */
export type WeeklyLine = { column: string; weeks: string[]; series: WeekSeries }
type WeeklyChart = {
  labels: string[]
  /** This period first, then the one compared when it has counts. */
  lines: WeeklyLine[]
  /** Unique users are not counted for "All time" (the table shows a dash). */
  unique: boolean
}

const shortDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

/** The block's weeks in this period and the one compared, or null before counting began. */
export function weeklyChart(
  report: UsageReport,
  block: UsageBlock,
  period: ReportPeriod,
): WeeklyChart | null {
  const lines = block.weekly
    .slice(0, 2)
    .flatMap((series, i) =>
      series ? [{ column: report.columns[i]!.label, weeks: report.weeks[i]!, series }] : [],
    )
  if (!block.weekly[0]) return null
  const length = Math.max(...lines.map(({ weeks }) => weeks.length))
  // All time has one line, so its dates label the axis. Lines compared share "Week n"; each
  // tooltip names its own line's week (`weekOf`).
  const labels =
    period === 'all'
      ? report.weeks[0]!.map(weekDate)
      : period === 'week'
        ? ['This week and last week']
        : Array.from({ length }, (_, w) => `Week ${w + 1}`)
  return { labels, lines, unique: period !== 'all' }
}

const weekDate = (week: string) => shortDate.format(new Date(week))

/** "week of 7 Dec 2026" for a line's point, or null past the line's last week. */
export function weekOf(line: WeeklyLine, index: number): string | null {
  const week = line.weeks[index]
  return week ? `week of ${weekDate(week)}` : null
}

/** A total over the weeks; a week before counting began adds nothing. */
const sum = (values: readonly (number | null)[]) =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0)

/** The last unique-users number, as the table shows it. */
export const lastNumber = (values: readonly (number | null)[]) =>
  [...values].reverse().find((value) => value != null) ?? null

export type BarRow = { label: string; values: number[] }
export type BarChart = { rows: BarRow[]; total: number }
export type BarUnit = readonly [singular: string, plural: string]

const lessonLabel = (number: number, title: string, planTitle: string) =>
  `Lesson ${number}: ${title} (${planTitle})`

const inBlock = (block: UsageBlock) => (lesson: { subjectGrade: number }) =>
  block.id == null || lesson.subjectGrade === block.id

/** The lessons downloaded or emailed most this period: values are [downloads, emails]. */
export function mostUsedLessons(report: UsageReport, block: UsageBlock, limit = 10): BarChart {
  const lessons = report.usedLessons
    .filter(inBlock(block))
    .map((lesson) => ({
      label: lessonLabel(lesson.number, lesson.title, lesson.planTitle),
      values: [lesson.downloaded, lesson.emailed],
    }))
    .sort((a, b) => sum(b.values) - sum(a.values))
  return { rows: lessons.slice(0, limit), total: lessons.length }
}

/** Every lesson opened this period whose plan and files were never downloaded or emailed: values are [times opened]. */
export function openedNotUsed(report: UsageReport, block: UsageBlock): BarChart {
  const lessons = report.unusedPlans.filter(inBlock(block)).flatMap((plan) =>
    plan.lessons
      .filter((lesson) => lesson.timesOpened > 0)
      .map((lesson) => ({
        label: lessonLabel(lesson.number, lesson.title, plan.title),
        values: [lesson.timesOpened],
      })),
  )
  lessons.sort((a, b) => b.values[0]! - a.values[0]!)
  return { rows: lessons, total: lessons.length }
}

/** A label cut to `max` characters with an ellipsis, for narrow screens. */
export function shorten(label: string, max: number): string {
  return label.length <= max ? label : `${label.slice(0, max - 1).trimEnd()}…`
}

/** The weekly chart in words, for screen readers. Totals are the table's. */
export function describeWeekly(chart: WeeklyChart): string {
  const parts = chart.lines.map(({ column, series }) => {
    const unique = lastNumber(series.unique)
    return (
      `${column}: ${plural(sum(series.opened), 'lesson')} opened, ` +
      `${plural(sum(series.downloads), 'download')}` +
      (chart.unique && unique != null ? `, ${plural(unique, 'unique user')}` : '') +
      ` over ${plural(series.opened.filter((value) => value != null).length, 'counted week')}.`
    )
  })
  return `Line chart of each week. ${parts.join(' ')}`
}

export function describeBars(title: string, chart: BarChart, units: BarUnit[]): string {
  if (!chart.rows.length) return `${title}: none.`
  const rows = chart.rows.map(({ label, values }) => {
    const counts = values.map((value, i) => {
      const [one, many] = units[i]!
      return `${value} ${value === 1 ? one : many}`
    })
    return `${label}, ${counts.join(' and ')}`
  })
  return `${title}, bar chart. ${rows.join('; ')}.`
}
