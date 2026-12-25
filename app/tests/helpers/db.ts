/**
 * Raw-SQL escape hatches for tests.
 *
 * Six specs independently hand-roll `(payload.db as unknown as { drizzle: … }).drizzle` to reach the
 * adapter, and they had already drifted — most type `execute` as returning `Promise<unknown>`, the
 * http suite as `Promise<{ rows: unknown[] }>`. Because the cast launders through `unknown`, the
 * compiler cannot flag any of them when the adapter shape changes; they have to be found by grep.
 *
 * This is the one definition new code should use. The five pre-existing sites still have their own
 * copies — converting them is worthwhile but is churn beyond the change that created this file, so
 * they are left as a landing place rather than rewritten in passing.
 */
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Payload } from 'payload'
import { sql } from '@payloadcms/db-postgres'

type DrizzleHandle = { execute: (q: unknown) => Promise<unknown> }

/** The drizzle handle behind a Payload instance, for statements the Local API cannot express. */
export function drizzleOf(payload: Payload): DrizzleHandle {
  return (payload as unknown as { db: { drizzle: DrizzleHandle } }).db.drizzle
}

/**
 * Delete rate-limit counters whose bucket key matches a LIKE pattern.
 *
 * Worth centralising because the bucket-key format is owned by `src/lib/rateLimit.ts` but is encoded
 * as string literals across the suite. If that scheme changes, these cleanups do not fail loudly —
 * they silently match nothing, and the symptom is a LATER, unrelated spec dying because a shared
 * daily budget was never released. That exact failure (six suites down with "Sign-ups are temporarily
 * paused") is what prompted this helper.
 */
export async function clearRateLimitBuckets(payload: Payload, likePattern: string): Promise<void> {
  await drizzleOf(payload).execute(
    sql`DELETE FROM "rate_limit_counters" WHERE "bucket_key" LIKE ${likePattern};`,
  )
}

/**
 * The start of the rate-limit window the app is in now, after waiting for a new one if the current
 * window has less than `timeNeededMs` left.
 *
 * ⚑ WHY: the limiter is a fixed window (`src/lib/rateLimit.ts`). A rollover resets the count to 1, so a
 * test that sends more requests than the cap across a boundary never sees a 429. That made
 * `userAdminActions` fail once in CI (2026-12-06) when its loop straddled the hour. Callers that need
 * the whole loop inside one window call this first and keep `timeNeededMs` above the loop's duration.
 */
export async function rateLimitWindowStart(
  windowMs: number,
  timeNeededMs: number,
): Promise<number> {
  const remainingMs = windowMs - (Date.now() % windowMs)
  if (remainingMs < timeNeededMs) await delay(remainingMs + 1)
  return Math.floor(Date.now() / windowMs) * windowMs
}

/** Remove this test target's hashed login keys, including trusted Local-API client counters. */
export async function clearLoginTargetBudget(payload: Payload, email: string): Promise<void> {
  const target = createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
  await clearRateLimitBuckets(payload, `login:%:${target}`)
  await clearRateLimitBuckets(payload, `loginClient:local:${target}`)
}

/**
 * Normalise a drizzle `execute` result to an array of rows.
 *
 * The adapter returns either a bare array or `{ rows }` depending on the driver path, so every caller
 * that reads rows re-writes the same ternary — and because each one launders through `unknown`, a
 * change in that shape is invisible to the compiler at all of them. There were four copies before
 * this existed (`src/lib/txDb.ts`, `tests/helpers/editRecovery.ts`, and two added by one spec).
 * Same charter as `drizzleOf` above: the one definition new code should use, with the pre-existing
 * sites left as a landing place rather than rewritten in passing.
 */
export function rowsOf<T = Record<string, unknown>>(result: unknown): T[] {
  return (Array.isArray(result) ? result : ((result as { rows?: unknown[] })?.rows ?? [])) as T[]
}
