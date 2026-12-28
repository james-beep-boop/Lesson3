import { afterAll, beforeAll, expect, it } from 'vitest'
import { createLocalReq } from 'payload'

import {
  exportVersionPrepareEndpoint,
  exportVersionStatusEndpoint,
} from '../../src/endpoints/exportVersion'
import { findPendingExportJob } from '../../src/jobs/generateVersionArtifact'
import { prewarmVersionArtifacts } from '../../src/jobs/prewarmVersionArtifacts'
import { createVersionFixture, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { deleteExportArtifacts, versionScope } from '../../src/generator/exportArtifacts'

let fx: RoleFixture

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)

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

  const readPrewarm = () =>
    Promise.all(
      (['docx', 'pdf'] as const).map((kind) =>
        findPendingExportJob(payload, { versionId: fx.version.id, kind }),
      ),
    )
  let backgroundIds: number[] = []
  let jobId: number | undefined

  try {
    await prewarmVersionArtifacts({ payload }, fx.version.id)
    const background = await readPrewarm()
    backgroundIds = background.flatMap((job) => (job ? [job.id] : []))

    expect(backgroundIds).toHaveLength(2)
    expect(background).toMatchObject([
      { queue: 'default', processing: false },
      { queue: 'default', processing: false },
    ])

    // A system pointer change leaves the new Official cold while the earlier jobs are queued.
    await payload.update({
      collection: 'lesson-plans',
      id: fx.plan.id,
      data: { officialVersion: requested.id },
      overrideAccess: true,
    })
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
    // Two slots of one job each, and both serve both queues.
    expect(runners).toMatchObject([
      { allQueues: true, limit: 1 },
      { allQueues: true, limit: 1 },
    ])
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
    const jobIds = jobId == null ? backgroundIds : [...backgroundIds, jobId]
    if (jobIds.length > 0) {
      await payload.delete({
        collection: 'payload-jobs',
        where: { id: { in: jobIds } },
      })
    }
    await deleteExportArtifacts({ scope: versionScope(requested.id), kind: 'docx' })
    await payload.update({
      collection: 'lesson-plans',
      id: fx.plan.id,
      data: { officialVersion: fx.version.id },
      overrideAccess: true,
    })
    await payload.delete({
      collection: 'lesson-bundle-versions',
      id: requested.id,
      overrideAccess: true,
    })
  }
})
