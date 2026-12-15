/**
 * The Kenyan secondary-school terms (issue 878), so usage can be shown by term and compared with the
 * term before, on a school server that is never online.
 *
 * Two sources, in this order:
 *   1. a school's corrections (Manage → System → Term dates, stored in the `system-settings` global as
 *      `termCorrections`), for example an early closing;
 *   2. the dates shipped with the app (`data/term-dates.json`), from the Ministry of Education
 *      circular for each year.
 *
 * A correction only changes a term the shipped file has: a year the file lacks has no terms until a
 * newer app (or, later, an online update) brings its circular.
 *
 * Dates are school days in Africa/Nairobi (`YYYY-MM-DD`); weeks start on Monday, like the usage
 * counts' weeks. Half term is inside its term. This module imports nothing from the server, so the
 * Manage panel can use it too.
 */
import type { Payload } from 'payload'

import shipped from '../data/term-dates.json'

/** What screens show where no term dates cover a date. */
export const TERM_DATES_NOT_SET = 'Term dates not set'

/** One term's days, first and last (both school days, `YYYY-MM-DD`). */
export type TermDays = { start: string; end: string }

/** A school's change to one shipped term. */
export type TermCorrection = TermDays & { year: number; term: number }

/** A term as it is used: the school's correction if it has one, else the circular's dates. */
export type Term = TermDays & {
  year: number
  term: number
  /** Stable for the term whatever its dates: the usage counts' `periodStart` for a term. */
  key: string
  /** "Term 3, 2026". */
  label: string
  /** The circular's dates, and where they came from. */
  ministry: TermDays & { circular: string; circularDate: string }
  /** True when this school changed the dates. */
  corrected: boolean
}

export type TermAt =
  | { status: 'running'; term: Term }
  /** Between terms: `term` is the last one that finished. */
  | { status: 'holiday'; term: Term }
  | { status: 'not-set' }

type ShippedYear = {
  year: number
  circular: string
  circularDate: string
  terms: { term: number; start: string; end: string }[]
}

const SHIPPED_YEARS = (shipped as { years: ShippedYear[] }).years

export const termKey = (year: number, term: number) => `${year}-T${term}`
export const termLabel = (year: number, term: number) => `Term ${term}, ${year}`

// ─── Days and weeks ────────────────────────────────────────────────────────────────────────────────

/** Africa/Nairobi is UTC+3 all year (no daylight saving), so a fixed offset is exact. */
const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/** The day (Africa/Nairobi) holding `at`, as `YYYY-MM-DD`. */
export const nairobiDay = (at: Date): string =>
  new Date(at.getTime() + NAIROBI_OFFSET_MS).toISOString().slice(0, 10)

/** The Monday of the week holding `day` (`YYYY-MM-DD`). */
export function mondayOf(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  const sinceMonday = (date.getUTCDay() + 6) % 7
  return new Date(date.getTime() - sinceMonday * DAY_MS).toISOString().slice(0, 10)
}

/** The Mondays of every week a term touches, first to last. */
export function termWeeks(term: TermDays): string[] {
  const weeks: string[] = []
  const last = mondayOf(term.end)
  for (let week = mondayOf(term.start); week <= last;) {
    weeks.push(week)
    week = new Date(Date.parse(`${week}T00:00:00Z`) + 7 * DAY_MS).toISOString().slice(0, 10)
  }
  return weeks
}

/** A real calendar day written `YYYY-MM-DD`. */
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

// ─── The terms in use ──────────────────────────────────────────────────────────────────────────────

/** Every term, in order, with the school's corrections applied. */
export function termsInUse(corrections?: readonly TermCorrection[] | null): Term[] {
  return SHIPPED_YEARS.flatMap(({ year, circular, circularDate, terms }) =>
    terms.map(({ term, start, end }) => {
      const fix = corrections?.find((row) => row.year === year && row.term === term)
      return {
        year,
        term,
        start: fix?.start ?? start,
        end: fix?.end ?? end,
        key: termKey(year, term),
        label: termLabel(year, term),
        ministry: { start, end, circular, circularDate },
        corrected: Boolean(fix),
      }
    }),
  ).sort((a, b) => a.start.localeCompare(b.start))
}

/** Stored corrections without Payload's row ids. */
export const termCorrectionsOf = (
  rows: readonly TermCorrection[] | null | undefined,
): TermCorrection[] =>
  (rows ?? []).map(({ year, term, start, end }) => ({ year, term, start, end }))

/** The terms in use on this server: shipped dates plus the school's corrections. */
export async function readTermsInUse(payload: Payload): Promise<Term[]> {
  const settings = await payload.findGlobal({
    slug: 'system-settings',
    select: { termCorrections: true },
    depth: 0,
    overrideAccess: true,
  })
  return termsInUse(settings.termCorrections)
}

/**
 * The term for a moment or a day: the running term, or during a holiday the last finished term.
 * "Not set" before the first known term, and in a year the dates do not cover (after the last).
 */
export function termAt(terms: readonly Term[], at: Date | string): TermAt {
  const day = typeof at === 'string' ? at : nairobiDay(at)
  const running = terms.find((term) => term.start <= day && day <= term.end)
  if (running) return { status: 'running', term: running }
  const year = Number(day.slice(0, 4))
  const finished = terms.filter((term) => term.end < day).at(-1)
  return finished && terms.some((term) => term.year === year)
    ? { status: 'holiday', term: finished }
    : { status: 'not-set' }
}

/** The same term a year earlier, or null when those dates are not known. */
export const sameTermLastYear = (terms: readonly Term[], term: Term): Term | null =>
  terms.find((other) => other.year === term.year - 1 && other.term === term.term) ?? null

/** The term just before this one (Term 3 of last year before Term 1), or null when not known. */
export function termBefore(terms: readonly Term[], term: Term): Term | null {
  const index = terms.findIndex((other) => other.key === term.key)
  return index > 0 ? terms[index - 1]! : null
}

// ─── Saving a school's corrections ─────────────────────────────────────────────────────────────────

/**
 * Check a whole new list of corrections from Manage → Term dates, and return it as it will be stored.
 * Throws an Error with a message for the Site Administrator when it can't be saved.
 *
 * A correction that matches the circular is dropped (that is "use the Ministry dates").
 *
 * ⚑ NO CHANGE MAY MOVE A DAY THAT HAS COME. The usage counts note who was active in a term as it
 * happens (`usage-seen`), so a day that has come keeps the term it had. Moving a first day changes
 * every day between the old and new first day, so both must be after today (a term that has started
 * keeps its first day). Moving a last day changes the days after the earlier of the two, so both
 * must be today or later (a term that has ended keeps its dates). These rules need the stored list
 * and today's date (`now`); without `now` only the shape and order are checked.
 */
export function checkTermCorrections(
  raw: unknown,
  now?: { stored: readonly TermCorrection[] | null | undefined; today: string },
): TermCorrection[] {
  if (!Array.isArray(raw)) throw new Error('Expected a list of term dates.')
  const shippedTerms = termsInUse()
  if (raw.length > shippedTerms.length) throw new Error('Too many term dates.')
  const corrections: TermCorrection[] = []
  for (const item of raw as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Expected a list of term dates.')
    }
    const { year, term, start, end, ...rest } = item as Record<string, unknown>
    if (Object.keys(rest).length) throw new Error('Unexpected term date details.')
    const known = shippedTerms.find((row) => row.year === year && row.term === term)
    if (!known) throw new Error('Only the terms listed here can be changed.')
    if (corrections.some((row) => row.year === known.year && row.term === known.term)) {
      throw new Error(`${known.label} is listed twice.`)
    }
    if (!isDay(start) || !isDay(end)) {
      throw new Error(`Enter the first and last day of ${known.label}.`)
    }
    if (start > end) {
      throw new Error(`The last day of ${known.label} must be after its first day.`)
    }
    if (!start.startsWith(`${known.year}-`) || !end.startsWith(`${known.year}-`)) {
      throw new Error(`Both days of ${known.label} must be in ${known.year}.`)
    }
    if (start !== known.ministry.start || end !== known.ministry.end) {
      corrections.push({ year: known.year, term: known.term, start, end })
    }
  }

  const after = termsInUse(corrections)
  // `after` is sorted by first day, so a term out of order or overlapping the next shows here.
  after.forEach((term, index) => {
    const next = after[index + 1]
    if (!next) return
    if (next.year < term.year || (next.year === term.year && next.term < term.term)) {
      throw new Error(`${next.label} must come before ${term.label}.`)
    }
    if (next.start <= term.end) {
      throw new Error(`${term.label} must end before ${next.label} starts.`)
    }
  })
  const before = now ? termsInUse(now.stored) : after
  for (const term of after) {
    const was = before.find((row) => row.key === term.key)!
    if (!now || (was.start === term.start && was.end === term.end)) continue
    if (was.end < now.today) {
      throw new Error(`${term.label} has ended, so its dates can no longer be changed.`)
    }
    if (term.end < now.today) {
      throw new Error(`The last day of ${term.label} can't be before today.`)
    }
    if (was.start !== term.start) {
      if (was.start <= now.today) {
        throw new Error(`${term.label} has started, so its first day can no longer be changed.`)
      }
      if (term.start <= now.today) {
        throw new Error(`The first day of ${term.label} must be after today.`)
      }
    }
  }
  return corrections.sort((a, b) => a.year - b.year || a.term - b.term)
}
