import { performance } from 'node:perf_hooks'
import {
  commitTransaction,
  createLocalReq,
  initTransaction,
  killTransaction,
  type Payload,
  type TaskConfig,
} from 'payload'

import {
  readCachedVersionSections,
  renderVersionSectionsCached,
} from '../generator/htmlSectionsCache'
import { captureException } from '../lib/errorTracking'
import { relId } from '../lib/relId'
import { takeAdvisoryLock } from '../lib/txDb'
import { prewarmVersionArtifacts } from './prewarmVersionArtifacts'

const WARM_LESSON_PLANS_SLUG = 'warmLessonPlans' as const

export const warmLessonPlansTask: TaskConfig<{
  input: Record<string, never>
  output: object
}> = {
  slug: WARM_LESSON_PLANS_SLUG,
  retries: 0,
  handler: async ({ req, req: { payload } }) => {
    const started = performance.now()
    let built = 0
    let cached = 0
    const { docs: plans } = await payload.find({
      collection: 'lesson-plans',
      select: { officialVersion: true },
      depth: 0,
      pagination: false,
      overrideAccess: true,
    })

    for (const plan of plans) {
      const versionId = relId(plan.officialVersion)
      if (versionId == null) continue

      if (await readCachedVersionSections(payload, versionId)) {
        cached++
      } else {
        try {
          await renderVersionSectionsCached(payload, versionId)
          built++
        } catch (error) {
          // generateForVersion's trusted findByID reports a deleted row as Payload's NotFound.
          const err = error as { name?: string; status?: number } | null
          if (err?.name !== 'NotFound' || err.status !== 404) throw error
          payload.logger.info({ versionId }, 'warmLessonPlans skipped — version no longer exists')
          continue
        }
      }
      await prewarmVersionArtifacts(req, versionId)
    }

    payload.logger.info(
      { built, cached, durationMs: Math.round(performance.now() - started) },
      'warmLessonPlans finished',
    )
    return { output: {} }
  },
}

/** Best-effort boot enqueue. The transaction keeps simultaneous boots from queuing two jobs. */
export async function enqueueWarmLessonPlans(payload: Payload): Promise<void> {
  try {
    const req = await createLocalReq({}, payload)
    try {
      await initTransaction(req)
      await takeAdvisoryLock(req, 'warmLessonPlans')
      const { docs } = await payload.find({
        collection: 'payload-jobs',
        limit: 1,
        depth: 0,
        select: { taskSlug: true },
        overrideAccess: true,
        where: {
          taskSlug: { equals: WARM_LESSON_PLANS_SLUG },
          completedAt: { exists: false },
          hasError: { not_equals: true },
        },
        req,
      })
      if (!docs.length) {
        await payload.jobs.queue({ task: WARM_LESSON_PLANS_SLUG, queue: 'default', input: {}, req })
      }
      await commitTransaction(req)
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  } catch (err) {
    payload.logger.error({ err }, 'warmLessonPlans enqueue failed')
    captureException(err, { job: WARM_LESSON_PLANS_SLUG })
  }
}
