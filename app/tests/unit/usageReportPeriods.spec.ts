import { describe, expect, it } from 'vitest'

import { termsInUse } from '../../src/lib/termDates'
import { hasUsageData, usageReportPeriods } from '../../src/lib/usageReportPeriods'

const terms = termsInUse()

describe('Usage report periods', () => {
  it('uses only the first five weeks of all three terms while the current term is running', () => {
    const { description, columns } = usageReportPeriods('term', '2027-09-29', terms)
    expect(description).toBe('Term 3, 2027 (week 5)')
    expect(
      columns.map(({ firstWeek, lastWeek, uniqueStart, coverage }) => [
        firstWeek,
        lastWeek,
        uniqueStart,
        coverage,
      ]),
    ).toEqual([
      ['2027-08-30', '2027-09-27', '2027-T3', 'first 5'],
      ['2027-05-03', '2027-05-31', '2027-T2', 'first 5'],
      ['2026-08-24', '2026-09-21', '2026-T3', 'first 5'],
    ])
  })

  it('uses the full lengths in the holidays and never extends a shorter term', () => {
    const running = usageReportPeriods('term', '2027-11-04', terms)
    expect(running.columns[2]).toMatchObject({ lastWeek: '2026-10-19', coverage: '9 weeks' })
    const ended = usageReportPeriods('term', '2027-12-14', terms)
    expect(ended.description).toBe('Term 3, 2027 (ended 5 Nov)')
    expect(ended.columns.map(({ coverage }) => coverage)).toEqual([
      '10 weeks',
      '13 weeks',
      '9 weeks',
    ])
  })

  it('aligns the first three Monday buckets of each year, including the week touching 1 January', () => {
    const { columns } = usageReportPeriods('year', '2027-01-12', terms)
    expect(
      columns.map(({ label, firstWeek, lastWeek, coverage }) => [
        label,
        firstWeek,
        lastWeek,
        coverage,
      ]),
    ).toEqual([
      ['2027', '2026-12-28', '2027-01-11', 'first 3'],
      ['2026', '2025-12-29', '2026-01-12', 'first 3'],
      ['2025', '2024-12-30', '2025-01-13', 'first 3'],
    ])
  })

  it('reports availability from the counting-start week and handles missing term dates', () => {
    const { columns } = usageReportPeriods('week', '2026-12-16', terms)
    expect(columns.map((column) => hasUsageData(column, '2026-12-14'))).toEqual([true, false])
    expect(columns.map((column) => hasUsageData(column))).toEqual([false, false])
    const term = usageReportPeriods('term', '2026-12-16', terms)
    expect(term.columns[2]).toMatchObject({ label: 'T3 2025', coverage: '–' })
    expect(term.columns.map((column) => hasUsageData(column, '2026-06-01'))).toEqual([
      true,
      true,
      false,
    ])
    expect(usageReportPeriods('term', '2030-01-07', terms)).toEqual({
      description: 'Term dates not set',
      columns: [],
    })
  })

  it('covers the full history in one all-time column', () => {
    const all = usageReportPeriods('all', '2027-01-04', terms, '2026-12-21')
    expect(all.columns).toEqual([
      {
        label: 'All time',
        coverage: '3 weeks',
        firstWeek: '2026-12-21',
        lastWeek: '2027-01-04',
        uniqueStart: null,
      },
    ])
  })
})
