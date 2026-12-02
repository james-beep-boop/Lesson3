import { afterAll, beforeAll, expect, it } from 'vitest'
import { createLocalReq } from 'payload'

import {
  exportVersionPrepareEndpoint,
  exportVersionStatusEndpoint,
} from '../../src/endpoints/exportVersion'
import { findPendingExportJob } from '../../src/jobs/generateVersionArtifact'
import { prewarmVersionArtifacts } from '../../src/jobs/prewarmVersionArtifacts'
import { createVersionFixture, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture

beforeAll(async () => {
  fx = await setupRoleFixture()
})

afterAll(async () => {
  await fx?.teardown()
})

it('finishes a teacher export before the older pre-warm jobs', async () => {
  const { payload } = fx
  const requested = await createVersionFixture(payload, {
    planId: fx.plan.id,
    subjectGradeId: fx.subjectGrade.id,
    semver: '1.0.1',
    title: 'Priority export',
  })

  await prewarmVersionArtifacts({ payload }, fx.version.id)
  const readPrewarm = () =>
    Promise.all(
      (['docx', 'pdf'] as const).map((kind) =>
        findPendingExportJob(payload, { versionId: fx.version.id, kind }),
      ),
    )
  const background = await readPrewarm()
  const backgroundIds = background.flatMap((job) => (job ? [job.id] : []))
  let jobId: number | undefined

  try {
    expect(backgroundIds).toHaveLength(2)
    expect(background).toMatchObject([
      { queue: 'default', processing: false },
      { queue: 'default', processing: false },
    ])

    const req = await createLocalReq(
      { user: { ...fx.users.teacher, collection: 'users' } },
      payload,
    )
    req.routeParams = { id: String(requested.id) }
    req.query = { as: 'docx' }
    const prep = await exportVersionPrepareEndpoint.handler(req)
    expect(prep.status).toBe(202)
    jobId = ((await prep.json()) as { jobId: number }).jobId

    const { autoRun } = payload.config.jobs
    const runners = typeof autoRun === 'function' ? await autoRun(payload) : autoRun
    expect(runners).toHaveLength(1)
    await payload.jobs.run({
      allQueues: runners?.[0].allQueues,
      queue: runners?.[0].queue,
      limit: 1,
      where: { id: { in: [...backgroundIds, jobId] } },
    })

    req.query.jobId = String(jobId)
    const status = await exportVersionStatusEndpoint.handler(req)
    expect(status.status).toBe(200)
    expect(await status.json()).toEqual({ state: 'ready' })
    expect(await readPrewarm()).toEqual(background)
  } finally {
    await payload.delete({
      collection: 'payload-jobs',
      where: { id: { in: jobId == null ? backgroundIds : [...backgroundIds, jobId] } },
    })
  }
})
