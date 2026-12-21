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

export const formatDay = (date: Date | string | number): string => dayFmt.format(new Date(date))
export const formatKenyaDateTime = (date: Date | string | number): string =>
  dateTimeFmt.format(new Date(date))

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
