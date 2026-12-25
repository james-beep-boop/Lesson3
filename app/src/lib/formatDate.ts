/**
 * The day-precision date this app shows on Manage rows, in the editor's "kept until" notice and in
 * ARES release labels — one format, so the same date reads identically on every surface.
 *
 * Fixed locale and time zone keep the server and browser in agreement.
 */
export const KENYA_TIME_ZONE = 'Africa/Nairobi'

const dayOptions = { day: '2-digit', month: 'short', year: 'numeric' } as const
const dayFmt = new Intl.DateTimeFormat('en-GB', { ...dayOptions, timeZone: KENYA_TIME_ZONE })
const calendarDayFmt = new Intl.DateTimeFormat('en-GB', { ...dayOptions, timeZone: 'UTC' })
const dateTimeFmt = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: KENYA_TIME_ZONE,
})

const shortDayFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: KENYA_TIME_ZONE,
})
const yearFmt = new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone: KENYA_TIME_ZONE })
const DAY_MS = 24 * 60 * 60 * 1000

export const formatDay = (date: Date | string | number): string => dayFmt.format(new Date(date))
export const formatKenyaDateTime = (date: Date | string | number): string =>
  dateTimeFmt.format(new Date(date))

/**
 * The short day a list row shows: "Today", "Yesterday", "20 Dec", and "20 Dec 2025" for another year.
 * Kenya has no daylight saving, so 24 hours earlier is always the day before.
 */
export function formatShortDay(date: Date | string | number, now: Date = new Date()): string {
  const at = new Date(date)
  const day = formatDay(at)
  if (day === formatDay(now)) return 'Today'
  if (day === formatDay(now.getTime() - DAY_MS)) return 'Yesterday'
  const short = shortDayFmt.format(at)
  const year = yearFmt.format(at)
  return year === yearFmt.format(now) ? short : `${short} ${year}`
}

/**
 * A calendar date (`YYYY-MM-DD`, e.g. an ARES release date) shown as that same day in every time
 * zone — never shifted to the reader's local midnight. Null when it is not a real date.
 */
export function formatCalendarDay(value: string | null | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00Z`)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null
  return calendarDayFmt.format(date)
}
