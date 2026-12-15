/**
 * The day the test server treats as today for the term-date rules (`src/lib/termDatesToday.ts`):
 * `docker-compose.test.yml` sets the app's `TERM_DATES_TODAY` to this. A Monday in Term 1, 2027, so
 * Term 1, 2027 has started (its first day is fixed) and Terms 2 and 3, 2027 are still to come. The
 * wire and browser tests save on this day whatever the real date. To run them against your own
 * server, start it with `TERM_DATES_TODAY=2027-02-15`.
 */
export const TEST_SERVER_TODAY = '2027-02-15'
