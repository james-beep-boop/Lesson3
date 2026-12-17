/**
 * The database steps of `scripts/make-big-school.ts` that a test pins
 * (`tests/int/bigSchoolDb.int.spec.ts`). That script runs when imported, so they live here.
 */
import { getPayload, type Payload, type SanitizedConfig } from 'payload'

import { markCountingStarted } from '../../src/lib/usageCounts'
import { bigSchoolRefusal } from './bigSchool'

/**
 * Connect to the database and throw unless it is new and empty (`bigSchoolRefusal`).
 *
 * ⚑ The app's start-up hook (`onInit` in payload.config.ts) writes: the usage-counting marker, the
 * supporting-file storage row, a warm-up job. So connect WITHOUT it, check, and only then run it, as
 * a normal start would. `key` keeps a test's instance apart from the one its suite uses.
 */
export async function connectToEmptyDatabase(
  config: SanitizedConfig | Promise<SanitizedConfig>,
  key?: string,
): Promise<Payload> {
  const payload = await getPayload({ config, cron: false, disableOnInit: true, key })
  const refusal = bigSchoolRefusal({
    users: (await payload.count({ collection: 'users', overrideAccess: true })).totalDocs,
    plans: (await payload.count({ collection: 'lesson-plans', overrideAccess: true })).totalDocs,
  })
  if (refusal) throw new Error(refusal)
  await payload.config.onInit?.(payload)
  return payload
}

/**
 * Say usage counting began in `week` (a Monday, as `usageWeek` names it). Start-up writes the
 * current week and never moves it, and the Usage report drops every week before it, so two years of
 * made-up counts would show as one week without this.
 */
export async function startCountingAt(payload: Payload, week: string): Promise<void> {
  // Start-up writes the row, but only logs a failure to: make sure there is one to move.
  await markCountingStarted(payload)
  const { docs } = await payload.update({
    collection: 'usage-counts',
    where: { action: { equals: 'counting-started' } },
    data: { week },
    depth: 0,
    overrideAccess: true,
  })
  if (docs.length !== 1 || docs[0].week !== week)
    throw new Error(`could not move the start of usage counting to ${week}`)
}
