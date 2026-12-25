import type { UsageAction } from './usageCounts'
import type { UsageBlock, UsageReport } from './usageReport'
import type { ReportPeriod } from './usageReportPeriods'

type Metric = UsageAction | 'unique-users'

const groups = [
  { title: null, rows: [['unique-users', 'Unique users']] },
  {
    title: 'Opened',
    rows: [
      ['plan-opened', 'Lesson plans opened'],
      ['lesson-opened', 'Lessons opened'],
      ['presentation-viewed', 'Presentations viewed'],
    ],
  },
  {
    title: 'Downloaded or emailed',
    rows: [
      ['download-word', 'Word'],
      ['download-pdf', 'PDF'],
      ['download-presentation', 'Presentation'],
      ['download-quick-check', 'Quick Checks'],
      ['download-answer-key', 'Answer keys'],
      ['download-other', 'Other files'],
      ['emailed', 'Emailed'],
    ],
  },
  {
    title: 'Other',
    rows: [
      ['edit-saved', 'Edits saved'],
      ['forum-post', 'Forum posts'],
      ['favourite-added', 'Favourites added'],
      ['sign-in', 'Sign-ins'],
    ],
  },
] as const

export function usageTableGroups(block: UsageBlock) {
  return groups.map(({ title, rows }) => ({
    title,
    rows: rows.filter(([action]) => action !== 'sign-in' || block.id == null),
  }))
}

export function usageTableCount(
  counts: UsageBlock['counts'][number] | undefined,
  action: Metric,
  period: ReportPeriod,
): number | null {
  return counts && !(period === 'all' && action === 'unique-users') ? (counts[action] ?? 0) : null
}

export function usageBlockGroups(report: UsageReport) {
  return {
    primary: [...report.subjects.filter((block) => block.yours), report.school],
    otherSubjects: report.subjects.filter((block) => !block.yours),
  }
}

export function unusedPlansFor(report: UsageReport, block: UsageBlock) {
  return block.id == null
    ? report.unusedPlans
    : report.unusedPlans.filter((plan) => plan.subjectGrade === block.id)
}

export const unusedLessonLabel = ({ number, title }: { number: number; title: string }) =>
  `Lesson ${number}: ${title}`
