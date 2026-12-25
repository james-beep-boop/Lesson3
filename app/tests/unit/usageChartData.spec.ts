import type { Payload, PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import {
  chartBlocks,
  describeBars,
  describeWeekly,
  lastNumber,
  mostUsedLessons,
  openedNotUsed,
  shorten,
  weekOf,
  weeklyChart,
} from '../../src/components/Manage/usageChartData'
import { usageCsvEndpoint } from '../../src/endpoints/usageReport'
import type { User, UsageCount } from '../../src/payload-types'
import { txDb } from '../../src/lib/txDb'
import { USAGE_ACTIONS, type UsageAction } from '../../src/lib/usageCounts'
import {
  readUsageReport,
  usageReportCsv,
  type UsageBlock,
  type UsageReport,
} from '../../src/lib/usageReport'
import type { ReportPeriod } from '../../src/lib/usageReportPeriods'
import type { CountedColumn, UsageRows } from '../../src/lib/usageReportRows'

const dateText = (week: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(week))

// The Usage panel's charts (issue 880) must show the same numbers as its tables. These tests run
// the real report over a fixed set of count rows (a stand-in for Payload's find) and compare.

type Row = Omit<UsageCount, 'id' | 'key'>
const row = (
  action: Row['action'],
  week: string,
  count: number,
  scope: Partial<Row> = {},
): Row => ({
  action,
  week,
  count,
  ...scope,
})
const planA = { subjectGrade: 1, planKey: 'plan:10' }
const planB = { subjectGrade: 2, planKey: 'ares:unit-b' }
const termSoFar = (week: string, count: number, subjectGrade?: number) =>
  row('unique-users-so-far', week, count, {
    periodKind: 'term',
    periodStart: week < '2027-08-01' ? '2027-T2' : '2027-T3',
    subjectGrade,
  })

const rows: Row[] = [
  row('counting-started', '2026-01-05', 0),
  // Term 3, 2027 (weeks from 30 Aug; "today" is in its week 5, 27 Sep).
  row('lesson-opened', '2027-08-30', 3, { ...planA, lessonKey: 'ares:a1' }),
  row('lesson-opened', '2027-09-13', 2, { ...planA, lessonKey: 'ares:a1' }),
  row('lesson-opened', '2027-09-06', 4, { ...planA, lessonKey: 'k2' }),
  row('lesson-opened', '2027-09-20', 1, { ...planA, lessonKey: 'legacy-3' }),
  row('download-presentation', '2027-09-06', 2, { ...planA, lessonKey: 'ares:a1' }),
  // Another key of the same lesson: both count for it.
  row('emailed', '2027-09-20', 1, { ...planA, lessonKey: 'k1' }),
  row('download-word', '2027-09-27', 5, planB),
  row('lesson-opened', '2027-09-27', 1, { ...planB, lessonKey: 'ares:b1' }),
  row('download-quick-check', '2027-09-27', 4, { ...planB, lessonKey: 'ares:b1' }),
  row('sign-in', '2027-09-06', 7),
  ...[2, 3, 3, 4].map((count, w) =>
    termSoFar(['2027-08-30', '2027-09-06', '2027-09-13', '2027-09-20'][w]!, count, 1),
  ),
  ...[3, 5].map((count, w) => termSoFar(['2027-08-30', '2027-09-06'][w]!, count)),
  // Term 2, 2027: only its first five weeks (3 to 31 May) are compared.
  row('lesson-opened', '2027-05-10', 6, { ...planA, lessonKey: 'ares:a1' }),
  row('download-pdf', '2027-05-17', 1, planA),
  row('lesson-opened', '2027-06-07', 9, { ...planA, lessonKey: 'ares:a1' }),
  termSoFar('2027-05-31', 5, 1),
  row('unique-users', '2027-05-31', 6, {
    periodKind: 'term',
    periodStart: '2027-T2',
    subjectGrade: 1,
  }),
  // The year and week numbers.
  row('unique-users-so-far', '2027-09-20', 9, { periodKind: 'year', periodStart: '2027-01-01' }),
  row('unique-users-so-far', '2027-09-27', 2, { periodKind: 'week', periodStart: '2027-09-27' }),
]

// The report adds its counts up in Postgres (`lib/usageReportRows.ts`, pinned against the old
// JavaScript sums by tests/int/usageReportEquivalence.int.spec.ts). Here the same rows come from the
// count rows above, picked out and added up in JavaScript.
vi.mock('../../src/lib/usageReportRows', () => ({ readUsageRows: usageRowsOf }))

const isUnique = (entry: Row) =>
  entry.action === 'unique-users' || entry.action === 'unique-users-so-far'

async function usageRowsOf(
  payload: Payload,
  period: ReportPeriod,
  columnsFor: (started: string) => CountedColumn[],
): Promise<UsageRows> {
  const all = (await payload.find({ collection: 'usage-counts' })).docs as Row[]
  const started = all.find((entry) => entry.action === 'counting-started')?.week
  const result: UsageRows = { started, totals: [], lessons: [], unique: [] }
  for (const { index, firstWeek, lastWeek, uniqueStart } of started ? columnsFor(started) : []) {
    for (const entry of all) {
      const subjectGrade = entry.subjectGrade ?? null
      const action = entry.action as UsageAction
      if (!USAGE_ACTIONS.includes(action) || entry.week < firstWeek || entry.week > lastWeek)
        continue
      const { week, count } = entry
      result.totals.push({ column: index, subjectGrade, action, week, count })
      if (index === 0 && subjectGrade != null && entry.planKey && count > 0) {
        const { planKey, lessonKey = null } = entry
        result.lessons.push({ subjectGrade, planKey, lessonKey, action, count })
      }
    }
    const candidates = all.filter(
      (entry) =>
        isUnique(entry) &&
        uniqueStart &&
        entry.periodKind === period &&
        entry.periodStart === uniqueStart &&
        entry.week >= started! &&
        entry.week <= lastWeek,
    )
    const owner = (entry: Row) => entry.subjectGrade ?? null
    // One number per owner and week: the final one where there is one.
    const snapshots = candidates.filter(
      (entry) =>
        entry.action === 'unique-users' ||
        !candidates.some(
          (other) =>
            owner(other) === owner(entry) &&
            other.week === entry.week &&
            other.action === 'unique-users',
        ),
    )
    for (const entry of snapshots) {
      const subjectGrade = owner(entry)
      const newest = !snapshots.some(
        (other) => owner(other) === subjectGrade && other.week > entry.week,
      )
      if (newest || entry.week >= firstWeek) {
        const { week, count } = entry
        result.unique.push({ column: index, subjectGrade, week, count, newest })
      }
    }
  }
  return result
}

const version = (id: number, lessons: { lessonId?: string; title: string }[], keys: string[]) => ({
  substrandName: `Plan ${id}`,
  lessons: lessons.map((lesson, index) => ({ id: `${id}-${index}`, number: index + 1, ...lesson })),
  lessonKeys: keys,
})

const grades = [
  { id: 1, displayName: 'Biology Grade 10' },
  { id: 2, displayName: 'Physics Grade 11' },
]
const officialPlans = [
  {
    ...version(
      100,
      [{ lessonId: 'a1', title: 'Cell parts' }, { title: 'Microscopes' }, { title: 'Osmosis' }],
      ['k1', 'k2', 'legacy-3'],
    ),
    id: 10,
    title: 'Cells',
    subjectGrade: 1,
  },
  {
    ...version(101, [{ lessonId: 'b1', title: 'Push and pull' }], ['m1']),
    id: 11,
    title: 'Forces',
    subjectGrade: 2,
    aresUnitId: 'unit-b',
  },
]

/** Payload's find over the rows above, with counting started in the week given. */
const requestWith = (countingStarted: string) =>
  ({
    payload: {
      find: async ({ collection }: { collection: string }) => ({
        docs:
          collection === 'usage-counts'
            ? rows.map((entry) =>
                entry.action === 'counting-started' ? { ...entry, week: countingStarted } : entry,
              )
            : collection === 'subject-grades'
              ? grades
              : [],
      }),
      db: { drizzle: { execute: vi.fn(async () => ({ rows: officialPlans })) } },
      findGlobal: async () => ({ termCorrections: [] }),
    },
  }) as unknown as PayloadRequest
const started = { early: '2026-01-05', late: '2027-09-13' }
const req = requestWith(started.early)
// Counting began in week 3 of Term 3, 2027, after the Term 2 weeks compared.
const lateReq = requestWith(started.late)
const subjectAdmin = {
  id: 5,
  roles: [],
  assignments: [{ role: 'subjectAdmin', subjectGrade: 1 }],
} as unknown as User
const siteAdmin = { id: 1, roles: ['siteAdmin'] } as unknown as User
const today = new Date('2027-09-29T09:00:00Z')

it('reads Official lesson data once without a Payload version list for a Subject Administrator', async () => {
  const req = requestWith(started.early)
  const find = vi.spyOn(req.payload, 'find')
  const { usedLessons } = await readUsageReport(req, subjectAdmin, 'all', today)
  expect((await txDb(req)).execute).toHaveBeenCalledOnce()
  expect(find.mock.calls.map(([options]) => options.collection)).toEqual([
    'usage-counts',
    'subject-grades',
  ])
  expect(usedLessons.map(({ plan }) => plan)).toEqual([10, 11])
})

const downloadActions = USAGE_ACTIONS.filter((action) => action.startsWith('download-'))
const total = (values: readonly (number | null | undefined)[]) =>
  values.reduce<number>((sum, value) => sum + (value ?? 0), 0)

function expectChartsMatchTables(
  block: UsageBlock,
  report: UsageReport,
  period: ReportPeriod,
  started: string,
) {
  block.counts.forEach((counts, i) => {
    const series = block.weekly[i]
    if (!counts) return expect(series).toBeNull()
    expect(total(series!.opened)).toBe(counts['lesson-opened'] ?? 0)
    expect(total(series!.downloads)).toBe(total(downloadActions.map((action) => counts[action])))
    // The table shows 0 for a counted column with no number stored yet; so does the chart.
    if (period === 'all') expect(series!.unique.every((value) => value == null)).toBe(true)
    else expect(lastNumber(series!.unique)).toBe(counts['unique-users'] ?? 0)
    // Weeks before counting began are gaps, never zeroes; every counted week has all three numbers.
    const counted = report.weeks[i]!.map((week) => week >= started)
    for (const values of [series!.opened, series!.downloads]) {
      expect(values.map((value) => value != null)).toEqual(counted)
    }
  })
}

describe('Usage CSV', () => {
  it('exports the chosen term with owned grades first, blanks before counting began, and unused lessons', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(today)
    try {
      const response = await usageCsvEndpoint.handler({
        ...lateReq,
        user: { ...subjectAdmin, collection: 'users' },
        url: 'http://localhost/api/usage-counts.csv?period=term',
      })
      const lines = (await response.text()).split('\r\n')
      expect(lines[0]).toBe('Block,Count,T3 2027 (first 5),T2 2027 (first 5),T3 2026 (first 5)')
      expect(lines.filter((line) => line.includes(',Unique users,'))).toEqual([
        'Biology Grade 10,Unique users,4,,',
        'Whole school,Unique users,0,,',
        'Physics Grade 11,Unique users,0,,',
      ])
      expect(lines.filter((line) => line.includes(',Sign-ins,'))).toEqual([
        'Whole school,Sign-ins,0,,',
      ])
      expect(lines.slice(lines.indexOf('Not used'))).toEqual([
        'Not used',
        'Block,Plan,Lesson,Opened but not used',
        'Biology Grade 10,Plan 100,Lesson 2: Microscopes,No',
        'Biology Grade 10,Plan 100,Lesson 3: Osmosis,Yes',
        'Whole school,Plan 100,Lesson 2: Microscopes,No',
        'Whole school,Plan 100,Lesson 3: Osmosis,Yes',
        '',
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves all-time unique users blank and makes stored titles safe for spreadsheets', async () => {
    const report = await readUsageReport(req, subjectAdmin, 'all', today)
    report.subjects[0]!.title = '=Cells, "Microscopes"'
    const lines = usageReportCsv(report, 'all').split('\r\n')
    expect(lines).toContain(`"'=Cells, ""Microscopes""",Unique users,`)
    expect(lines).toContain(`"'=Cells, ""Microscopes""",Word,0`)
  })
})

describe('Usage charts', () => {
  it.each(
    (['term', 'year', 'week', 'all'] as const).flatMap(
      (period) =>
        [
          [period, 'early'],
          [period, 'late'],
        ] as const,
    ),
  )('match the tables for every block (%s, counting started %s)', async (period, since) => {
    const report = await readUsageReport(
      since === 'late' ? lateReq : req,
      subjectAdmin,
      period,
      today,
    )
    for (const block of chartBlocks(report)) {
      expectChartsMatchTables(block, report, period, started[since])
      const unusedOpened = openedNotUsed(report, block)
      expect(unusedOpened.total).toBe(block.notUsed?.opened ?? 0)
      expect(unusedOpened.rows).toHaveLength(unusedOpened.total)
    }
  })

  it('leaves the weeks before counting began empty', async () => {
    const report = await readUsageReport(lateReq, subjectAdmin, 'term', today)
    const biology = report.subjects.find((block) => block.id === 1)!
    expect(biology.weekly[0]).toEqual({
      opened: [null, null, 2, 1, 0],
      downloads: [null, null, 0, 0, 0],
      unique: [null, null, 3, 4, 4],
    })
    // Term 2 ended before counting began: no line at all.
    expect(biology.weekly[1]).toBeNull()
    expect(weeklyChart(report, biology, 'term')!.lines).toHaveLength(1)
    const year = await readUsageReport(lateReq, siteAdmin, 'year', today)
    const opened = year.school.weekly[0]!.opened
    expect(opened.slice(-5)).toEqual([null, null, 2, 1, 1])
    expect(opened.slice(0, -3).every((value) => value == null)).toBe(true)
  })

  it('draws this term and the first weeks of the term compared, week by week', async () => {
    const report = await readUsageReport(req, subjectAdmin, 'term', today)
    const biology = report.subjects.find((block) => block.id === 1)!
    const chart = weeklyChart(report, biology, 'term')!
    expect(chart.labels).toEqual(['Week 1', 'Week 2', 'Week 3', 'Week 4', 'Week 5'])
    expect(chart.lines).toEqual([
      {
        column: 'T3 2027',
        weeks: ['2027-08-30', '2027-09-06', '2027-09-13', '2027-09-20', '2027-09-27'],
        // Emails are not downloads. Week 5 has no number yet: last week's stands, as in the table.
        series: { opened: [3, 4, 2, 1, 0], downloads: [0, 2, 0, 0, 0], unique: [2, 3, 3, 4, 4] },
      },
      {
        column: 'T2 2027',
        weeks: ['2027-05-03', '2027-05-10', '2027-05-17', '2027-05-24', '2027-05-31'],
        // The final number wins over the so-far number of the same week; 7 June is week 6.
        series: {
          opened: [0, 6, 0, 0, 0],
          downloads: [0, 0, 1, 0, 0],
          unique: [0, 0, 0, 0, 6],
        },
      },
    ])
    expect(describeWeekly(chart)).toBe(
      'Line chart of each week. T3 2027: 10 lessons opened, 2 downloads, 4 unique users over 5' +
        ' counted weeks. T2 2027: 6 lessons opened, 1 download, 6 unique users over 5 counted weeks.',
    )
    // Each line's tooltip names its own week, not the other line's.
    expect(weekOf(chart.lines[0]!, 1)).toBe(`week of ${dateText('2027-09-06')}`)
    expect(weekOf(chart.lines[1]!, 1)).toBe(`week of ${dateText('2027-05-10')}`)
  })

  it('gives each line of the Week chart its own week', async () => {
    const report = await readUsageReport(req, siteAdmin, 'week', today)
    const chart = weeklyChart(report, report.school, 'week')!
    expect(chart.labels).toEqual(['This week and last week'])
    expect(chart.lines.map((line) => weekOf(line, 0))).toEqual([
      `week of ${dateText('2027-09-27')}`,
      `week of ${dateText('2027-09-20')}`,
    ])
  })

  it('ranks lessons by downloads and emails, and lists those only opened by times opened', async () => {
    const report = await readUsageReport(req, siteAdmin, 'term', today)
    expect(mostUsedLessons(report, report.school)).toEqual({
      total: 2,
      rows: [
        { label: 'Lesson 1: Push and pull (Plan 101)', values: [4, 0] },
        { label: 'Lesson 1: Cell parts (Plan 100)', values: [2, 1] },
      ],
    })
    // Physics was downloaded as a whole plan, so its opened lesson counts as used.
    expect(openedNotUsed(report, report.school)).toEqual({
      total: 2,
      rows: [
        { label: 'Lesson 2: Microscopes (Plan 100)', values: [4] },
        { label: 'Lesson 3: Osmosis (Plan 100)', values: [1] },
      ],
    })
    const physics = report.subjects.find((block) => block.id === 2)!
    expect(mostUsedLessons(report, physics).rows.map(({ values }) => values)).toEqual([[4, 0]])
    expect(openedNotUsed(report, physics).rows).toEqual([])
  })

  it('uses singular nouns for one download, email or opening in chart descriptions', () => {
    expect(
      describeBars(
        'Files by lesson',
        {
          total: 2,
          rows: [
            { label: 'Lesson 1', values: [1, 0] },
            { label: 'Lesson 2', values: [2, 1] },
          ],
        },
        [
          ['download', 'downloads'],
          ['email', 'emails'],
        ],
      ),
    ).toContain('Lesson 1, 1 download and 0 emails; Lesson 2, 2 downloads and 1 email.')
    expect(
      describeBars('Expanded lessons', { total: 1, rows: [{ label: 'Lesson 1', values: [1] }] }, [
        ['time opened', 'times opened'],
      ]),
    ).toContain('Lesson 1, 1 time opened.')
  })

  it('lists every lesson opened but not used, not only ten', () => {
    const lessons = Array.from({ length: 14 }, (_, n) => ({
      number: n + 1,
      title: `Lesson ${n + 1}`,
      opened: true,
      timesOpened: n + 1,
    }))
    const report = {
      unusedPlans: [{ id: 10, title: 'Cells', subjectGrade: 1, lessons }],
    } as unknown as UsageReport
    const chart = openedNotUsed(report, { id: 1 } as UsageBlock)
    expect(chart.total).toBe(14)
    expect(chart.rows.map(({ values }) => values[0])).toEqual(
      Array.from({ length: 14 }, (_, n) => 14 - n),
    )
  })

  it('offers the Subject Administrator their own subject-grade first, the Site Administrator the school', async () => {
    const titles = async (user: User) =>
      chartBlocks(await readUsageReport(req, user, 'week', today)).map(({ title }) => title)
    expect(await titles(subjectAdmin)).toEqual([
      'Biology Grade 10',
      'Whole school',
      'Physics Grade 11',
    ])
    expect(await titles(siteAdmin)).toEqual([
      'Whole school',
      'Biology Grade 10',
      'Physics Grade 11',
    ])
  })

  it('labels all-time weeks by date and draws no unique users', async () => {
    const report = await readUsageReport(req, siteAdmin, 'all', today)
    const chart = weeklyChart(report, report.school, 'all')!
    expect(chart.lines).toHaveLength(1)
    expect(chart.unique).toBe(false)
    expect(chart.labels[0]).toBe('5 Jan 2026')
  })

  it('shortens long lesson names with an ellipsis', () => {
    expect(shorten('Lesson 1: Cell parts', 22)).toBe('Lesson 1: Cell parts')
    expect(shorten('Lesson 12: The structure of the cell membrane (Cells)', 22)).toBe(
      'Lesson 12: The struct…',
    )
  })
})
