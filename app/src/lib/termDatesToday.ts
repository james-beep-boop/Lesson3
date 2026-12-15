/**
 * Today, for the term-date rules (issue 878): which terms Manage → Term dates shows as ended or
 * started, and what the Save lets a Site Administrator change (`checkTermCorrections`). Server only.
 *
 * ⚑ TEST-ONLY SWITCH. `TERM_DATES_TODAY=YYYY-MM-DD` fixes that day, so the wire and browser tests
 * save a change on a known day instead of the real one, which would leave no term to change once the
 * shipped dates are past. `docker-compose.test.yml` sets it for the CI test server (the tests read
 * the same day from `tests/helpers/termDatesToday.ts`). Never set it on an installation: there it
 * would let ended terms change. It changes nothing else: usage counts always use the real time.
 */
import { isDay, nairobiDay } from './termDates'

export function termDatesToday(now = new Date()): string {
  const fixed = process.env.TERM_DATES_TODAY
  if (!fixed) return nairobiDay(now)
  if (!isDay(fixed)) throw new Error('TERM_DATES_TODAY must be a day written YYYY-MM-DD.')
  return fixed
}
