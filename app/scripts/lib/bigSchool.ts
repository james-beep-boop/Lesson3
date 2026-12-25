/**
 * The parts of `scripts/make-big-school.ts` that need no database, kept apart so a unit test can
 * import them (that script boots Payload when it is imported). Pinned by `tests/unit/bigSchool.spec.ts`.
 */
import { createHash } from 'node:crypto'

/** Every account the script makes uses this address domain. */
export const BIG_SCHOOL_EMAIL_DOMAIN = 'big-school.test'

/**
 * Why the script must not start, before Payload connects, or null.
 *
 * ⚑ Outside production mode Payload "pushes" its schema at connect: it changes the tables of
 * whatever database it is given before any line of the script runs. Only in production mode (after
 * `payload migrate`) does the empty-database check below run before anything is written.
 */
export function bigSchoolModeRefusal(nodeEnv: string | undefined): string | null {
  if (nodeEnv === 'production') return null
  return (
    'refusing to run: set NODE_ENV=production and run `payload migrate` first. In any other mode ' +
    'Payload changes the tables of the database it is given before this script can check it.'
  )
}

/**
 * Why the database is not one to fill with test data, or null. Only a new, empty database qualifies:
 * any account or lesson plan means someone uses it, and this script makes accounts whose password
 * it prints.
 */
export function bigSchoolRefusal({
  users,
  plans,
}: {
  users: number
  plans: number
}): string | null {
  if (users === 0 && plans === 0) return null
  return (
    `refusing to run: this database already has ${users} account(s) and ${plans} lesson plan(s). ` +
    'This script is for a new, empty, throwaway database only.'
  )
}

/** A whole number from 0 to `n - 1` chosen by `key`: the same on every run. */
export function pick(key: string, n: number): number {
  return createHash('sha256').update(key).digest().readUInt32BE(0) % n
}

/** The weeks (their Mondays, as `weekOf` names them) of the `count` weeks up to `now`, newest first. */
export function pastWeeks(now: Date, count: number, weekOf: (at: Date) => string): string[] {
  const weeks: string[] = []
  for (let back = 0; weeks.length < count; back++) {
    const week = weekOf(new Date(now.getTime() - back * 7 * 24 * 60 * 60 * 1000))
    if (week !== weeks.at(-1)) weeks.push(week)
  }
  return weeks
}
