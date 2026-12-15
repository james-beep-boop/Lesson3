import { afterEach, describe, expect, it, vi } from 'vitest'

import { termDatesToday } from '../../src/lib/termDatesToday'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("the term-date rules' today", () => {
  it('is the real day in Nairobi when no test day is set', () => {
    vi.stubEnv('TERM_DATES_TODAY', '')
    expect(termDatesToday(new Date('2027-11-05T20:59:59Z'))).toBe('2027-11-05')
    expect(termDatesToday(new Date('2027-11-05T21:00:00Z'))).toBe('2027-11-06')
  })

  it('is the test day when one is set, and refuses one that is not a day', () => {
    vi.stubEnv('TERM_DATES_TODAY', '2027-02-15')
    expect(termDatesToday(new Date('2030-06-01T09:00:00Z'))).toBe('2027-02-15')
    for (const bad of ['15/02/2027', '2027-02-30', 'today']) {
      vi.stubEnv('TERM_DATES_TODAY', bad)
      expect(() => termDatesToday(), bad).toThrow(/TERM_DATES_TODAY/)
    }
  })
})
