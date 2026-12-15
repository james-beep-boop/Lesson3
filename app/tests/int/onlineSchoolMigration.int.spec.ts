/**
 * Issue 897: the online-school migration's real `up` on the disposable integration DB. A server that
 * existed before the upgrade (an account, or a settings row older than an hour) becomes Online; a
 * new database, whose row an earlier migration of the same run has just made, stays Offline.
 *
 * Each case runs in a transaction that is rolled back, so the schema and data are left as they were.
 * The accounts are a stand-in users table made inside that transaction.
 */
import { sql } from '@payloadcms/db-postgres'
import { getPayload, type Payload } from 'payload'
import { beforeAll, expect, it } from 'vitest'

import config from '../../src/payload.config'
import { up } from '../../src/migrations/20261215_120000_online_school'
import { drizzleOf, rowsOf } from '../helpers/db'

type Db = ReturnType<typeof drizzleOf>
type TxDb = Db & { transaction: <T>(run: (tx: Db) => Promise<T>) => Promise<T> }

let payload: Payload
beforeAll(async () => {
  payload = await getPayload({ config })
  // The singleton row the earlier migrations guarantee.
  await payload.findGlobal({ slug: 'system-settings', overrideAccess: true })
}, 60_000)

const rolledBack = new Error('rolled back')

async function onlineAfterUp(rowAge: string, accounts: boolean): Promise<boolean[]> {
  let result: boolean[] = []
  await expect(
    (drizzleOf(payload) as TxDb).transaction(async (db) => {
      await db.execute(sql`ALTER TABLE "system_settings" DROP COLUMN "features_online_school"`)
      await db.execute(sql`UPDATE "system_settings" SET "created_at" = now() - ${rowAge}::interval`)
      // A stand-in users table, with one account or none; the real one is set aside.
      await db.execute(sql`ALTER TABLE "users" RENAME TO "users_aside"`)
      await db.execute(sql`CREATE TABLE "users" (id serial PRIMARY KEY)`)
      if (accounts) await db.execute(sql`INSERT INTO "users" DEFAULT VALUES`)
      await up({ db, payload, req: {} } as never)
      result = rowsOf<{ online: boolean }>(
        await db.execute(sql`SELECT "features_online_school" AS online FROM "system_settings"`),
      ).map((row) => row.online)
      throw rolledBack
    }),
  ).rejects.toBe(rolledBack)
  return result
}

it('keeps a new database Offline: its settings row was made moments ago and it has no account', async () => {
  expect(await onlineAfterUp('5 seconds', false)).toEqual([false])
})

it('makes a server Online when it already has an account', async () => {
  expect(await onlineAfterUp('5 seconds', true)).toEqual([true])
})

it.each(['2 hours', '3 days', '200 days'])(
  'makes a server set up on an earlier release Online even before anyone registered (row %s old)',
  async (age) => {
    expect(await onlineAfterUp(age, false)).toEqual([true])
  },
)
