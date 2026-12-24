/** The short day on a forum row (issue 1208): days change at midnight in Nairobi (UTC+3), not in UTC. */
import { describe, expect, it } from 'vitest'

import { formatShortDay } from '../../src/lib/formatDate'

describe('formatShortDay', () => {
  // 23 December 2026, 00:30 in Nairobi; still the 22nd in UTC.
  const justAfterMidnight = new Date('2026-12-22T21:30:00Z')

  it.each([
    ['the same minute', '2026-12-22T21:30:00Z', 'Today'],
    ['midnight exactly', '2026-12-22T21:00:00Z', 'Today'],
    ['one second before midnight', '2026-12-22T20:59:59Z', 'Yesterday'],
    ['the first second of yesterday', '2026-12-21T21:00:00Z', 'Yesterday'],
    ['one second before yesterday', '2026-12-21T20:59:59Z', '21 Dec'],
    ['the first day of this year', '2025-12-31T21:00:00Z', '1 Jan'],
    ['the last second of last year', '2025-12-31T20:59:59Z', '31 Dec 2025'],
    ['the same day last year', '2025-12-23T09:00:00Z', '23 Dec 2025'],
  ])('just after midnight: %s', (_when, at, shown) => {
    expect(formatShortDay(at, justAfterMidnight)).toBe(shown)
  })

  it('just before midnight, the whole day is still Today', () => {
    const justBeforeMidnight = new Date('2026-12-23T20:59:00Z')
    expect(formatShortDay('2026-12-22T21:00:00Z', justBeforeMidnight)).toBe('Today')
    expect(formatShortDay('2026-12-22T20:59:00Z', justBeforeMidnight)).toBe('Yesterday')
  })

  it('on 1 January, 31 December is Yesterday', () => {
    expect(formatShortDay('2026-12-31T09:00:00Z', new Date('2027-01-01T06:00:00Z'))).toBe(
      'Yesterday',
    )
  })
})
