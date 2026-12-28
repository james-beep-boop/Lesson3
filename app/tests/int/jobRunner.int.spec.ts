import config from '@payload-config'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { runWaitingJobs } from '../../src/jobs/runner'

let payload: Payload
let ids: number[] = []

beforeAll(async () => {
  payload = await getPayload({ config })
}, 60_000)

afterAll(async () => {
  if (ids.length) await payload.delete({ collection: 'payload-jobs', where: { id: { in: ids } } })
})

it('never gives the same job to two runners', async () => {
  // A warm step for another render version ends at once without doing anything.
  for (let i = 0; i < 20; i++) {
    const job = await payload.jobs.queue({
      task: 'warmLessonPlans',
      queue: 'default',
      input: { renderVersion: -1 },
    })
    ids.push(Number(job.id))
  }
  const ran: number[] = []
  // Only this spec's jobs: other specs leave jobs in the same database.
  const runner = Object.assign(Object.create(payload) as Payload, {
    crons: [{}],
    jobs: {
      run: async (args: Parameters<Payload['jobs']['run']>[0]) => {
        const result = await payload.jobs.run({ ...args, where: { id: { in: ids } } })
        ran.push(...Object.keys(result.jobStatus ?? {}).map(Number))
        return result
      },
    },
  })

  await Promise.all(Array.from({ length: 4 }, () => runWaitingJobs(runner)))

  expect(ran.sort((a, b) => a - b)).toEqual(ids)
  const left = await payload.count({ collection: 'payload-jobs', where: { id: { in: ids } } })
  expect(left.totalDocs).toBe(0)
  ids = []
})
