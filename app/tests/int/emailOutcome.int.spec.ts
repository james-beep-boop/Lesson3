/**
 * Whether email is getting through (issue 737), against the real `email_outcome` table: the two
 * writes in `lib/emailOutcome.ts`, and a System settings Save during an outage, which must not put
 * back "not failing". Requires a DB, like all of `tests/int`.
 */
import { describe, it, beforeAll, afterAll, expect } from 'vitest'
import { getPayload, type Payload } from 'payload'
import { sql } from '@payloadcms/db-postgres'

import config from '../../src/payload.config.js'
import { readEmailOutcome, recordEmailOutcome } from '../../src/lib/emailOutcome.js'
import { poolDb } from '../../src/lib/txDb.js'

let payload: Payload
const clear = () => poolDb(payload).execute(sql`DELETE FROM "email_outcome"`)

beforeAll(async () => {
  payload = await getPayload({ config })
  await clear()
}, 60_000)

afterAll(async () => {
  if (!payload) return
  await clear()
})

describe('email outcome', () => {
  it('reads nothing, then failing, then not failing once a send goes out', async () => {
    expect(await readEmailOutcome(payload)).toBeNull()

    await recordEmailOutcome(payload, 'sent')
    expect(await readEmailOutcome(payload)).toBeNull()

    await recordEmailOutcome(payload, 'failed')
    const failed = await readEmailOutcome(payload)
    expect(failed?.failing).toBe(true)
    expect(Date.parse(failed!.lastFailedAt!)).toBeGreaterThan(Date.now() - 60_000)

    await recordEmailOutcome(payload, 'sent')
    expect(await readEmailOutcome(payload)).toEqual({
      failing: false,
      lastFailedAt: failed!.lastFailedAt,
    })
  })

  it('survives a System settings Save made while email is failing', async () => {
    // The Save reads the global first, as the endpoint does, then the send fails, then it writes.
    await payload.findGlobal({ slug: 'system-settings', depth: 0, overrideAccess: true })
    await recordEmailOutcome(payload, 'failed')
    // `data: {}` still writes every column back from the stored copy (as `installationId.ts` relies on),
    // and changes no setting another test file may be using.
    await payload.updateGlobal({ slug: 'system-settings', data: {}, overrideAccess: true })
    expect((await readEmailOutcome(payload))?.failing).toBe(true)
  })
})
