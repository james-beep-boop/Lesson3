import type { Payload, PayloadEmailAdapter as EmailAdapter } from 'payload'
import { sql } from '@payloadcms/db-postgres'
import { boolean, integer, pgTable, timestamp } from 'drizzle-orm/pg-core'

import { poolDb, rowsOf } from './txDb'

/**
 * Is email getting through, and when did it last fail (issue 737)? For Manage → System's Email row.
 *
 * ⚑ RECORDED AT THE ADAPTER, NOT READ FROM JOB ROWS. Failed email jobs are kept, but successful ones
 * are deleted (`deleteJobOnComplete`), so job rows can say "it failed" and never "it has worked since".
 * Wrapping the adapter's `sendEmail` sees every real send, and only real sends: a job that returns
 * early without sending (a reset already used, an account already confirmed) records nothing.
 *
 * ⚑ A FLAG, NOT TWO TIMES TO COMPARE. A failure sets `failing`; the next send that goes out clears it.
 * The last write wins, so the order is the order the sends finished, not what the clock said. An
 * offline school's server clock can be corrected backwards, and a later success stamped earlier than
 * the failure would otherwise leave the row in attention. The time is kept only to show.
 *
 * ⚑ ITS OWN TABLE, NOT FIELDS ON THE `system-settings` GLOBAL. A settings Save writes every column
 * of that global back from the copy it read, so a send recorded meanwhile would be overwritten with
 * the stale value. Payload never writes this table. It is registered in `payload.config.ts` only so
 * dev and test `push` create and keep it (as `rate_limit_counters` is); migration
 * `20261211_210000_email_outcome` creates it in production. One row, id 1, made by the first failure.
 *
 * ⚑ NO ADDRESS, NO ERROR TEXT, NO RECIPIENT is stored, so the row cannot show them.
 *
 * ⚑ THE POOL, NOT THE REQUEST'S TRANSACTION. A failed send throws, and a job's transaction would
 * roll back with it, taking the failure along. And recording never throws: a send must not fail, or
 * be reported as failed, because its bookkeeping did.
 */
export const emailOutcomeTable = pgTable('email_outcome', {
  id: integer('id').primaryKey(),
  failing: boolean('failing').notNull().default(false),
  last_failed_at: timestamp('last_failed_at', { withTimezone: true, precision: 3 }),
})

export type EmailOutcome = { failing: boolean; lastFailedAt: string | null }

export async function recordEmailOutcome(payload: Payload, outcome: 'sent' | 'failed') {
  try {
    await poolDb(payload).execute(
      outcome === 'failed'
        ? sql`INSERT INTO "email_outcome" ("id", "failing", "last_failed_at") VALUES (1, true, now())
            ON CONFLICT ("id") DO UPDATE SET "failing" = true, "last_failed_at" = now()`
        : // Only writes when it changes something, so a healthy site does not write on every send.
          sql`UPDATE "email_outcome" SET "failing" = false WHERE "failing"`,
    )
  } catch (err) {
    payload.logger.warn({ err }, `could not record that an email was ${outcome}`)
  }
}

/** The adapter, unchanged, except that every send records its outcome afterwards. */
export function recordingEmailOutcomes<T>(adapter: EmailAdapter<T>): EmailAdapter<T> {
  return (args) => {
    const inner = adapter(args)
    return {
      ...inner,
      sendEmail: async (message) => {
        let result: T
        try {
          result = await inner.sendEmail(message)
        } catch (err) {
          await recordEmailOutcome(args.payload, 'failed')
          throw err
        }
        await recordEmailOutcome(args.payload, 'sent')
        return result
      },
    }
  }
}

/** The outcome, or null if nothing is recorded or it cannot be read (the row then reads Ready). */
export async function readEmailOutcome(payload: Payload): Promise<EmailOutcome | null> {
  try {
    const row = rowsOf(
      await poolDb(payload).execute(
        sql`SELECT "failing", "last_failed_at" FROM "email_outcome" WHERE "id" = 1`,
      ),
    )[0]
    if (!row) return null
    const at = row.last_failed_at as string | Date | null
    return {
      failing: row.failing === true,
      lastFailedAt: at == null ? null : new Date(at).toISOString(),
    }
  } catch (err) {
    payload.logger.warn({ err }, 'could not read when email last failed')
    return null
  }
}
