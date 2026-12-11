import type { Payload, PayloadEmailAdapter as EmailAdapter } from 'payload'
import { sql } from '@payloadcms/db-postgres'

import { poolDb, rowsOf } from './txDb'

/**
 * When email last went out, and when it last failed (issue 737), for Manage → System's Email row.
 *
 * ⚑ RECORDED AT THE ADAPTER, NOT READ FROM JOB ROWS. Failed email jobs are kept, but successful ones
 * are deleted (`deleteJobOnComplete`), so job rows can say "it failed" and never "it has worked since".
 * Wrapping the adapter's `sendEmail` sees every real send, and only real sends: a job that returns
 * early without sending (a reset already used, an account already confirmed) records nothing.
 *
 * ⚑ ONLY TWO TIMES. No address, no error text, no recipient is stored, so the row cannot show them.
 *
 * ⚑ THE POOL, NOT THE REQUEST'S TRANSACTION. A failed send throws, and a job's transaction would
 * roll back with it, taking the failure time along. And recording never throws: a send must not
 * fail, or be reported as failed, because its bookkeeping did.
 */
export type EmailOutcome = { lastSentAt: string | null; lastFailedAt: string | null }

export async function recordEmailOutcome(payload: Payload, outcome: 'sent' | 'failed') {
  const column = outcome === 'sent' ? 'email_last_sent_at' : 'email_last_failed_at'
  try {
    await poolDb(payload).execute(
      sql`UPDATE "system_settings" SET ${sql.identifier(column)} = now()`,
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

const iso = (value: unknown): string | null =>
  value == null ? null : new Date(value as string | Date).toISOString()

/** The two times, or null if they cannot be read (the panel then shows the plain configured state). */
export async function readEmailOutcome(payload: Payload): Promise<EmailOutcome | null> {
  try {
    const row = rowsOf(
      await poolDb(payload).execute(sql`
        SELECT "email_last_sent_at", "email_last_failed_at" FROM "system_settings" ORDER BY "id" LIMIT 1
      `),
    )[0]
    if (!row) return null
    return { lastSentAt: iso(row.email_last_sent_at), lastFailedAt: iso(row.email_last_failed_at) }
  } catch (err) {
    payload.logger.warn({ err }, 'could not read when email last failed')
    return null
  }
}
