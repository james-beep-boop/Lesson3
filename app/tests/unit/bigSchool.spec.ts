/**
 * The guards and helpers of `scripts/make-big-school.ts` (`scripts/lib/bigSchool.ts`). The script
 * makes accounts with a printed password and writes thousands of rows, so the "only a new, empty,
 * throwaway database" rule is pinned here rather than left to review.
 */
import { describe, expect, it } from 'vitest'

import {
  bigSchoolModeRefusal,
  bigSchoolRefusal,
  pastWeeks,
  pick,
} from '../../scripts/lib/bigSchool'
import { usageWeek } from '../../src/lib/usageCounts'

describe('bigSchoolModeRefusal', () => {
  it('allows only production mode, where Payload changes no tables at connect', () => {
    expect(bigSchoolModeRefusal('production')).toBeNull()
    for (const mode of [undefined, '', 'development', 'test', 'Production'])
      expect(bigSchoolModeRefusal(mode)).toMatch(/^refusing to run: set NODE_ENV=production/)
  })
})

describe('bigSchoolRefusal', () => {
  it('allows a database with no accounts and no lesson plans', () => {
    expect(bigSchoolRefusal({ users: 0, plans: 0 })).toBeNull()
  })

  it.each([
    { users: 1, plans: 0 },
    { users: 0, plans: 1 },
    { users: 154, plans: 201 },
  ])('refuses a database already in use ($users accounts, $plans plans)', (counts) => {
    expect(bigSchoolRefusal(counts)).toBe(
      `refusing to run: this database already has ${counts.users} account(s) and ` +
        `${counts.plans} lesson plan(s). This script is for a new, empty, throwaway database only.`,
    )
  })
})

describe('pick', () => {
  it('is the same on every run and stays in range', () => {
    expect(pick('topic1', 7)).toBe(pick('topic1', 7))
    const picks = Array.from({ length: 500 }, (_, index) => pick(`key${index}`, 7))
    expect(picks.every((value) => Number.isInteger(value) && value >= 0 && value < 7)).toBe(true)
    expect(new Set(picks).size).toBe(7)
  })
})

describe('pastWeeks', () => {
  it('lists two years of distinct Mondays, newest first, as the counts name weeks', () => {
    const now = new Date('2026-12-17T09:00:00Z')
    const weeks = pastWeeks(now, 104, usageWeek)
    expect(weeks).toHaveLength(104)
    expect(weeks[0]).toBe(usageWeek(now))
    expect(weeks[0]).toBe('2026-12-14')
    expect(new Set(weeks).size).toBe(104)
    for (const [index, week] of weeks.entries()) {
      expect(new Date(`${week}T00:00:00Z`).getUTCDay()).toBe(1)
      if (index) expect(week < weeks[index - 1]).toBe(true)
    }
    expect(weeks.at(-1)).toBe('2024-12-23')
  })
})
