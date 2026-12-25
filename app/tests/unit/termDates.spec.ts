/**
 * Term dates (issue 878): the shipped Ministry dates, a school's corrections, and the one helper the
 * usage code uses to find the term for a date, its weeks, the same term last year and the term before.
 */
import { describe, expect, it } from 'vitest'

import shipped from '../../src/data/term-dates.json'
import {
  checkTermCorrections,
  mondayOf,
  nairobiDay,
  sameTermLastYear,
  termAt,
  termBefore,
  termsInUse,
  termWeeks,
  type Term,
} from '../../src/lib/termDates'

const terms = termsInUse()
const find = (key: string, list: Term[] = terms) => list.find((term) => term.key === key)!
const at = (day: string, list: Term[] = terms) => {
  const found = termAt(list, day)
  return found.status === 'not-set' ? 'not-set' : `${found.status} ${found.term.label}`
}

describe('the shipped dates', () => {
  it('are the circulars’ secondary-school terms, each year with its circular', () => {
    expect(
      terms.map(({ label, start, end, ministry }) => [label, start, end, ministry.circular]),
    ).toEqual([
      ['Term 1, 2026', '2026-01-05', '2026-04-02', 'MOE.HQS/3/13/3/VOL I'],
      ['Term 2, 2026', '2026-04-27', '2026-07-31', 'MOE.HQS/3/13/3/VOL I'],
      ['Term 3, 2026', '2026-08-24', '2026-10-23', 'MOE.HQS/3/13/3/VOL I'],
      ['Term 1, 2027', '2027-01-04', '2027-04-02', 'MOE.HQS/3/13/3/VOL III'],
      ['Term 2, 2027', '2027-05-03', '2027-07-30', 'MOE.HQS/3/13/3/VOL III'],
      ['Term 3, 2027', '2027-08-30', '2027-11-05', 'MOE.HQS/3/13/3/VOL III'],
    ])
    expect(shipped.years.map(({ year, circularDate }) => [year, circularDate])).toEqual([
      [2026, '2025-10-09'],
      [2027, '2026-10-19'],
    ])
    expect(terms.every((term) => !term.corrected)).toBe(true)
  })

  it('open on a Monday and close on the weekday the circular gives', () => {
    const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay()
    expect(terms.map((term) => [weekday(term.start), weekday(term.end)])).toEqual([
      [1, 4],
      [1, 5],
      [1, 5],
      [1, 5],
      [1, 5],
      [1, 5],
    ])
  })
})

describe('the term for a date', () => {
  it('is the running term inside a term, on its first and last day', () => {
    expect(at('2026-01-05')).toBe('running Term 1, 2026')
    expect(at('2026-06-10')).toBe('running Term 2, 2026')
    expect(at('2026-10-23')).toBe('running Term 3, 2026')
  })

  it('is still the running term at half term, which the term includes', () => {
    expect(at('2026-02-27')).toBe('running Term 1, 2026')
    expect(at('2027-06-18')).toBe('running Term 2, 2027')
  })

  it('is the last finished term in a holiday, also across the new year', () => {
    expect(at('2026-04-03')).toBe('holiday Term 1, 2026')
    expect(at('2026-08-23')).toBe('holiday Term 2, 2026')
    expect(at('2026-12-14')).toBe('holiday Term 3, 2026')
    expect(at('2027-01-02')).toBe('holiday Term 3, 2026')
    expect(at('2027-12-20')).toBe('holiday Term 3, 2027')
  })

  it('is not set before the first known term and after the last known year', () => {
    expect(at('2025-11-30')).toBe('not-set')
    expect(at('2026-01-04')).toBe('not-set')
    expect(at('2028-01-10')).toBe('not-set')
    expect(termAt([], '2026-06-10')).toEqual({ status: 'not-set' })
  })

  it('reads a moment in Nairobi time (UTC+3)', () => {
    expect(nairobiDay(new Date('2026-01-04T20:59:59Z'))).toBe('2026-01-04')
    expect(termAt(terms, new Date('2026-01-04T20:59:59Z'))).toEqual({ status: 'not-set' })
    expect(termAt(terms, new Date('2026-01-04T21:00:00Z'))).toMatchObject({
      status: 'running',
      term: { key: '2026-T1' },
    })
  })

  it('uses a school correction over the shipped date', () => {
    const corrected = termsInUse([{ year: 2026, term: 3, start: '2026-08-24', end: '2026-10-09' }])
    const term3 = find('2026-T3', corrected)
    expect(term3).toMatchObject({ end: '2026-10-09', corrected: true })
    expect(term3.ministry).toMatchObject({ start: '2026-08-24', end: '2026-10-23' })
    expect(at('2026-10-12', corrected)).toBe('holiday Term 3, 2026')
    expect(at('2026-10-12')).toBe('running Term 3, 2026')
    expect(find('2026-T2', corrected).corrected).toBe(false)
  })
})

describe('weeks, last year and the term before', () => {
  it('lists the Monday of every week the term touches', () => {
    const weeks = termWeeks(find('2026-T1'))
    expect(weeks[0]).toBe('2026-01-05')
    expect(weeks.at(-1)).toBe('2026-03-30')
    expect(weeks).toHaveLength(13)
    expect(weeks.every((week) => mondayOf(week) === week)).toBe(true)
    // A term opening mid-week starts in that week's Monday.
    expect(termWeeks({ start: '2026-09-02', end: '2026-09-14' })).toEqual([
      '2026-08-31',
      '2026-09-07',
      '2026-09-14',
    ])
  })

  it('finds the same term last year, and says when last year is missing', () => {
    expect(sameTermLastYear(terms, find('2027-T2'))?.label).toBe('Term 2, 2026')
    expect(sameTermLastYear(terms, find('2026-T2'))).toBeNull()
  })

  it('finds the term before, across the new year', () => {
    expect(termBefore(terms, find('2026-T3'))?.label).toBe('Term 2, 2026')
    expect(termBefore(terms, find('2027-T1'))?.label).toBe('Term 3, 2026')
    expect(termBefore(terms, find('2026-T1'))).toBeNull()
  })
})

describe('saving a school’s corrections', () => {
  const now = { stored: [], today: '2026-09-01' }
  const fix = (term: number, start: string, end: string, year = 2026) => ({
    year,
    term,
    start,
    end,
  })
  const fails = (raw: unknown, message: RegExp, when: typeof now | undefined = now) =>
    expect(() => checkTermCorrections(raw, when)).toThrow(message)

  it('keeps a changed term and drops one set back to the Ministry dates', () => {
    expect(
      checkTermCorrections(
        [fix(1, '2027-01-04', '2027-04-02', 2027), fix(3, '2026-08-24', '2026-10-16')],
        now,
      ),
    ).toEqual([fix(3, '2026-08-24', '2026-10-16')])
    expect(checkTermCorrections([], now)).toEqual([])
  })

  it('refuses anything but whole, real days inside the term’s year', () => {
    fails({}, /list of term dates/)
    fails([fix(3, '2026-08-24', '2026-10-32')], /first and last day of Term 3, 2026/)
    fails([fix(3, '24/08/2026', '2026-10-16')], /first and last day/)
    fails([fix(3, '2026-10-16', '2026-08-24')], /must be after its first day/)
    fails([fix(3, '2026-08-24', '2027-01-08')], /must be in 2026/)
    fails([{ ...fix(3, '2026-08-24', '2026-10-16'), note: 'x' }], /Unexpected/)
  })

  it('refuses a term the dates do not list, or one listed twice', () => {
    fails([fix(4, '2026-11-02', '2026-11-20')], /Only the terms listed here/)
    fails([fix(1, '2028-01-03', '2028-04-01', 2028)], /Only the terms listed here/)
    fails([fix(3, '2026-08-24', '2026-10-16'), fix(3, '2026-08-24', '2026-10-09')], /listed twice/)
  })

  it('refuses terms that overlap or change order', () => {
    fails([fix(3, '2026-07-27', '2026-10-23')], /Term 2, 2026 must end before Term 3, 2026/)
    fails([fix(2, '2027-11-15', '2027-11-26', 2027)], /Term 2, 2027 must come before Term 3, 2027/)
  })

  it('keeps an ended term as it was, and never ends a changed term before today', () => {
    fails([fix(2, '2026-04-27', '2026-07-24')], /Term 2, 2026 has ended/)
    fails([fix(3, '2026-08-24', '2026-08-28')], /last day of Term 3, 2026 can't be before today/)
    // An ended term's correction can't be removed either.
    fails([], /Term 2, 2026 has ended/, {
      stored: [fix(2, '2026-04-27', '2026-07-24')] as never,
      today: '2026-09-01',
    })
    // A running term can end today.
    expect(checkTermCorrections([fix(3, '2026-08-24', '2026-09-01')], now)).toHaveLength(1)
    // Without today, only the shape and order are checked (the endpoint's first pass).
    expect(checkTermCorrections([fix(2, '2026-04-27', '2026-07-24')])).toHaveLength(1)
  })

  // A day that has come keeps its term: the usage counts already noted who was active in it.
  it('never moves a first day that has come, later or earlier', () => {
    // Term 3, 2026 started on 24 August: its first day stays, later or earlier, also on its first day.
    fails([fix(3, '2026-08-31', '2026-10-23')], /Term 3, 2026 has started/)
    fails([fix(3, '2026-08-17', '2026-10-23')], /Term 3, 2026 has started/)
    fails([fix(3, '2026-08-25', '2026-10-23')], /has started/, { stored: [], today: '2026-08-24' })
    // Nor can a correction to it be removed once it has started.
    fails([], /Term 3, 2026 has started/, {
      stored: [fix(3, '2026-08-31', '2026-10-23')] as never,
      today: '2026-09-01',
    })
    // A term still to come can move its first day, but only to a day after today.
    const before2027 = { stored: [], today: '2026-12-14' }
    expect(
      checkTermCorrections([fix(1, '2027-01-11', '2027-04-02', 2027)], before2027),
    ).toHaveLength(1)
    expect(
      checkTermCorrections([fix(1, '2027-01-05', '2027-04-02', 2027)], {
        stored: [],
        today: '2027-01-03',
      }),
    ).toHaveLength(1)
    fails([fix(1, '2027-01-03', '2027-04-02', 2027)], /must be after today/, {
      stored: [],
      today: '2027-01-03',
    })
    fails([fix(1, '2027-01-04', '2027-04-02', 2027)], /after today/, {
      stored: [fix(1, '2027-01-11', '2027-04-02', 2027)] as never,
      today: '2027-01-04',
    })
    fails(
      [fix(1, '2027-01-08', '2027-04-02', 2027)],
      /first day of Term 1, 2027 must be after today/,
      {
        stored: [fix(1, '2027-01-11', '2027-04-02', 2027)] as never,
        today: '2027-01-08',
      },
    )
    // The task's case: on 8 January the school says term opens on 11 January, after it opened.
    fails([fix(1, '2027-01-11', '2027-04-02', 2027)], /Term 1, 2027 has started/, {
      stored: [],
      today: '2027-01-08',
    })
  })
})
