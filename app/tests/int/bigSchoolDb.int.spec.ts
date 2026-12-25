/**
 * The database steps of `scripts/make-big-school.ts` (`scripts/lib/bigSchoolDb.ts`) against the
 * real test database, which is never empty while this suite runs.
 */
import { sql } from '@payloadcms/db-postgres'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { connectToEmptyDatabase, startCountingAt } from '../../scripts/lib/bigSchoolDb'
import config from '../../src/payload.config.js'
import type { User } from '../../src/payload-types'
import { drizzleOf, rowsOf } from '../helpers/db'
import { createUserVerified, deleteUserFixture, MARK } from '../helpers/fixtures'

let payload: Payload
let user: User

beforeAll(async () => {
  payload = await getPayload({ config })
  // At least one account, so the database counts as in use whatever ran before.
  user = await createUserVerified(payload, {
    name: `${MARK}big-school`,
    email: `${MARK.toLowerCase()}big-school@example.com`,
    password: `${MARK}pw-Aa1!`,
  })
}, 60_000)

afterAll(async () => {
  await deleteUserFixture(payload, user.id)
})

it('refuses a database in use before the start-up hook can write anything', async () => {
  const onInit = vi.fn()
  const spied = { ...(await config), onInit }
  const key = `${MARK}big-school-guard`
  await expect(connectToEmptyDatabase(spied, key)).rejects.toThrow(
    /^refusing to run: this database already has \d+ account\(s\) and \d+ lesson plan\(s\)\./,
  )
  expect(onInit).not.toHaveBeenCalled()
  await (await getPayload({ config: spied, key, cron: false, disableOnInit: true })).destroy()
}, 60_000)

it('moves the start of usage counting back to the oldest week, keeping one marker', async () => {
  const marker = async () =>
    rowsOf<{ week: string }>(
      await drizzleOf(payload).execute(
        sql`SELECT "week" FROM "usage_counts" WHERE "action" = 'counting-started'`,
      ),
    )
  const before = await marker()
  try {
    // Start-up wrote this week; earlier specs may have written an older one. Either way it moves.
    await startCountingAt(payload, '2024-12-23')
    expect(await marker()).toEqual([{ week: '2024-12-23' }])
    await startCountingAt(payload, '2023-01-02')
    expect(await marker()).toEqual([{ week: '2023-01-02' }])
  } finally {
    // Other specs read the marker: put back what was there.
    if (before.length) await startCountingAt(payload, before[0].week)
    else
      await drizzleOf(payload).execute(
        sql`DELETE FROM "usage_counts" WHERE "action" = 'counting-started'`,
      )
  }
})
