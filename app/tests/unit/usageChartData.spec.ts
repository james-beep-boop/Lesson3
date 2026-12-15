import type { PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'

import {
  chartBlocks,
  describeWeekly,
  lastNumber,
  mostUsedLessons,
  openedNotUsed,
  shorten,
  weeklyChart,
} from '../../src/components/Manage/usageChartData'
import type { User, UsageCount } from '../../src/payload-types'
import { USAGE_ACTIONS } from '../../src/lib/usageCounts'
import { readUsageReport, type UsageBlock } from '../../src/lib/usageReport'
import type { ReportPeriod } from '../../src/lib/usageReportPeriods'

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

const version = (id: number, lessons: { lessonId?: string; title: string }[], keys: string[]) => ({
  id,
  meta: { substrand_name: `Plan ${id}` },
  lessons: lessons.map((lesson, index) => ({ id: `${id}-${index}`, number: index + 1, ...lesson })),
  lessonKeys: keys,
})

const docs: Record<string, unknown[]> = {
  'usage-counts': rows,
  'subject-grades': [
    { id: 1, displayName: 'Biology Grade 10' },
    { id: 2, displayName: 'Physics Grade 11' },
  ],
  'lesson-plans': [
    { id: 10, title: 'Cells', subjectGrade: 1, officialVersion: 100 },
    { id: 11, title: 'Forces', subjectGrade: 2, officialVersion: 101, aresUnitId: 'unit-b' },
  ],
  'lesson-bundle-versions': [
    version(
      100,
      [{ lessonId: 'a1', title: 'Cell parts' }, { title: 'Microscopes' }, { title: 'Osmosis' }],
      ['k1', 'k2', 'legacy-3'],
    ),
    version(101, [{ lessonId: 'b1', title: 'Push and pull' }], ['m1']),
  ],
}

const req = {
  payload: {
    find: async ({ collection }: { collection: string }) => ({ docs: docs[collection] ?? [] }),
    findGlobal: async () => ({ termCorrections: [] }),
  },
} as unknown as PayloadRequest
const subjectAdmin = {
  id: 5,
  roles: [],
  assignments: [{ role: 'subjectAdmin', subjectGrade: 1 }],
} as unknown as User
const siteAdmin = { id: 1, roles: ['siteAdmin'] } as unknown as User
const today = new Date('2027-09-29T09:00:00Z')

const usedActions = USAGE_ACTIONS.filter((a) => a.startsWith('download-') || a === 'emailed')
const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0)

function expectChartsMatchTables(block: UsageBlock, period: ReportPeriod) {
  block.counts.forEach((counts, i) => {
    const series = block.weekly[i]
    if (!counts) return expect(series).toBeNull()
    expect(total(series!.opened)).toBe(counts['lesson-opened'] ?? 0)
    expect(total(series!.used)).toBe(total(usedActions.map((action) => counts[action] ?? 0)))
    if (period !== 'all') expect(lastNumber(series!.unique)).toBe(counts['unique-users'] ?? null)
  })
}

describe('Usage charts', () => {
  it.each(['term', 'year', 'week', 'all'] as const)(
    'match the tables for every block (%s)',
    async (period) => {
      const report = await readUsageReport(req, subjectAdmin, period, today)
      for (const block of chartBlocks(report)) {
        expectChartsMatchTables(block, period)
        const unusedOpened = openedNotUsed(report, block, Infinity)
        expect(unusedOpened.total).toBe(block.notUsed?.opened ?? 0)
        expect(unusedOpened.rows).toHaveLength(unusedOpened.total)
      }
    },
  )

  it('draws this term and the first weeks of the term compared, week by week', async () => {
    const report = await readUsageReport(req, subjectAdmin, 'term', today)
    const biology = report.subjects.find((block) => block.id === 1)!
    const chart = weeklyChart(report, biology, 'term')!
    expect(chart.labels).toEqual(['Week 1', 'Week 2', 'Week 3', 'Week 4', 'Week 5'])
    expect(chart.lines).toEqual([
      {
        column: 'T3 2027',
        series: { opened: [3, 4, 2, 1, 0], used: [0, 2, 0, 1, 0], unique: [2, 3, 3, 4, null] },
      },
      {
        column: 'T2 2027',
        // The final number wins over the so-far number of the same week; 7 June is week 6.
        series: {
          opened: [0, 6, 0, 0, 0],
          used: [0, 0, 1, 0, 0],
          unique: [null, null, null, null, 6],
        },
      },
    ])
    expect(describeWeekly(chart)).toBe(
      'Line chart of each week. T3 2027: 10 lessons opened, 3 downloaded or emailed, 4 unique users' +
        ' over 5 weeks. T2 2027: 6 lessons opened, 1 downloaded or emailed, 6 unique users over 5 weeks.',
    )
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
    expect(openedNotUsed(report, report.school, 1)).toMatchObject({
      total: 2,
      rows: [{ values: [4] }],
    })
    const physics = report.subjects.find((block) => block.id === 2)!
    expect(mostUsedLessons(report, physics).rows.map(({ values }) => values)).toEqual([[4, 0]])
    expect(openedNotUsed(report, physics).rows).toEqual([])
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
