import { BasePayload, type PayloadRequest } from 'payload'
import { expect, it, vi } from 'vitest'

import { expireEditRecoveryTask } from '../../src/jobs/expireEditRecovery'
import { purgeDeletedItemsTask } from '../../src/jobs/purgeDeletedItems'

it.each([
  { scenario: 'on the first pass', fail: false },
  { scenario: 'after a transient write failure', fail: true },
])('keeps both task records $scenario', async ({ fail }) => {
  const payload = new BasePayload()
  const tasks = [expireEditRecoveryTask, purgeDeletedItemsTask]
  payload.config = { jobs: { tasks } } as typeof payload.config
  const req = { payload } as PayloadRequest
  let global = {}
  const db = {
    sessions: { stats: { db: { execute: vi.fn() } } },
    beginTransaction: vi.fn().mockResolvedValue('stats'),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    findGlobal: async () => structuredClone(global),
    updateGlobal: vi.fn(async ({ data }) => {
      global = structuredClone(data)
    }),
    // Both tasks already have a pending job, so only the statistics are written.
    count: async () => ({ totalDocs: 1 }),
  }
  payload.db = db as unknown as typeof payload.db
  if (fail) db.updateGlobal.mockRejectedValueOnce(new Error('Temporary database failure'))

  const result = await payload.jobs.handleSchedules({ queue: 'default', req })

  expect(global).toMatchObject({
    stats: {
      scheduledRuns: {
        queues: {
          default: {
            tasks: {
              [expireEditRecoveryTask.slug]: { lastScheduledRun: expect.any(String) },
              [purgeDeletedItemsTask.slug]: { lastScheduledRun: expect.any(String) },
            },
          },
        },
      },
    },
  })
  expect(result.errored).toHaveLength(fail ? 1 : 0)
  expect(db.rollbackTransaction).toHaveBeenCalledTimes(fail ? 1 : 0)
  expect(db.commitTransaction).toHaveBeenCalledTimes(2)
  expect(req.transactionID).toBeUndefined()
})
