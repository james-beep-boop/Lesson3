import {
  mondayOf,
  sameTermLastYear,
  TERM_DATES_NOT_SET,
  termAt,
  termBefore,
  termKey,
  termWeeks,
  type Term,
} from './termDates'

export const REPORT_PERIODS = ['week', 'term', 'year', 'all'] as const
export type ReportPeriod = (typeof REPORT_PERIODS)[number]

export type UsageColumn = {
  label: string
  coverage: string
  firstWeek: string | null
  lastWeek: string | null
  /** U1's periodStart for a unique-users snapshot. */
  uniqueStart: string | null
}

type UsageWindow = {
  label: string
  weeks: string[]
  uniqueStart: string | null
}

const shortDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})
const fullDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})
const weeksText = (weeks: number) => `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`

function comparisonColumns(windows: UsageWindow[], elapsedWeeks?: number): UsageColumn[] {
  return windows.map(({ label, weeks, uniqueStart }) => {
    const included = weeks.slice(0, elapsedWeeks)
    return {
      label,
      coverage: !included.length
        ? '–'
        : included.length < weeks.length
          ? `first ${included.length}`
          : weeksText(included.length),
      firstWeek: included[0] ?? null,
      lastWeek: included.at(-1) ?? null,
      uniqueStart,
    }
  })
}

/** Compare whole Nairobi weeks. A shortened comparison stops at the matching U1 snapshot week. */
export function usageReportPeriods(
  period: ReportPeriod,
  today: string,
  terms: readonly Term[],
  countingStarted?: string,
): { description: string; columns: UsageColumn[] } {
  const thisWeek = mondayOf(today)
  const year = Number(today.slice(0, 4))
  if (period === 'week') {
    const lastWeek = new Date(Date.parse(thisWeek) - 7 * 86_400_000).toISOString().slice(0, 10)
    return {
      description: `Week of ${fullDate.format(new Date(thisWeek))}`,
      columns: comparisonColumns([
        { label: 'This week', weeks: [thisWeek], uniqueStart: thisWeek },
        { label: 'Last week', weeks: [lastWeek], uniqueStart: lastWeek },
      ]),
    }
  }
  if (period === 'year') {
    const windows = [year, year - 1, year - 2].map((y) => ({
      label: String(y),
      weeks: termWeeks({ start: `${y}-01-01`, end: `${y}-12-31` }),
      uniqueStart: `${y}-01-01`,
    }))
    const elapsed = termWeeks({ start: `${year}-01-01`, end: today }).length
    return {
      description: `${year} (first ${weeksText(elapsed)})`,
      columns: comparisonColumns(windows, elapsed),
    }
  }
  if (period === 'all') {
    const started = countingStarted && countingStarted <= thisWeek ? countingStarted : null
    return {
      description: started ? `All time (since ${fullDate.format(new Date(started))})` : 'All time',
      columns: [
        {
          label: 'All time',
          coverage: started ? weeksText(termWeeks({ start: started, end: today }).length) : '–',
          firstWeek: started,
          lastWeek: thisWeek,
          uniqueStart: null,
        },
      ],
    }
  }

  const selected = termAt(terms, today)
  if (selected.status === 'not-set') return { description: TERM_DATES_NOT_SET, columns: [] }
  const { term, status } = selected
  const running = status === 'running'
  const elapsed = running ? termWeeks({ start: term.start, end: today }).length : undefined
  const previous = termBefore(terms, term)
  const lastYear = sameTermLastYear(terms, term)
  return {
    description: running
      ? `${term.label} (week ${elapsed})`
      : `${term.label} (ended ${shortDate.format(new Date(term.end))})`,
    columns: comparisonColumns(
      [
        { label: `T${term.term} ${term.year}`, weeks: termWeeks(term), uniqueStart: term.key },
        {
          label: previous ? `T${previous.term} ${previous.year}` : 'Last term',
          weeks: previous ? termWeeks(previous) : [],
          uniqueStart: previous?.key ?? null,
        },
        {
          label: `T${term.term} ${term.year - 1}`,
          weeks: lastYear ? termWeeks(lastYear) : [],
          uniqueStart: termKey(term.year - 1, term.term),
        },
      ],
      elapsed,
    ),
  }
}

export function hasUsageData(column: UsageColumn, countingStarted?: string): boolean {
  return Boolean(
    column.firstWeek && column.lastWeek && countingStarted && countingStarted <= column.lastWeek,
  )
}
