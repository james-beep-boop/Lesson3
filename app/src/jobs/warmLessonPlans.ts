import { sql } from '@payloadcms/db-postgres'
import {
  commitTransaction,
  createLocalReq,
  initTransaction,
  killTransaction,
  type Payload,
  type PayloadRequest,
  type TaskConfig,
} from 'payload'

import {
  readCachedVersionSections,
  renderVersionSectionsCached,
} from '../generator/htmlSectionsCache'
import { GENERATOR_RENDER_VERSION } from '../generator/renderVersion'
import { captureException } from '../lib/errorTracking'
import { relId } from '../lib/relId'
import { rowsOf, takeAdvisoryLock, tryAdvisoryLock, txDb } from '../lib/txDb'
import { prewarmVersionArtifacts } from './prewarmVersionArtifacts'

const WARM_LESSON_PLANS_SLUG = 'warmLessonPlans' as const

interface WarmLessonPlansInput {
  renderVersion: number
  afterPlanId?: number
  startedAt?: number
  built?: number
  cached?: number
}

export const warmLessonPlansTask: TaskConfig<{ input: WarmLessonPlansInput; output: object }> = {
  slug: WARM_LESSON_PLANS_SLUG,
  retries: 0,
  inputSchema: [
    { name: 'renderVersion', type: 'number', required: true },
    ...(['afterPlanId', 'startedAt', 'built', 'cached'] as const).map((name) => ({
      name,
      type: 'number' as const,
    })),
  ],
  handler: async ({ input, req, req: { payload } }) => {
    if (input.renderVersion !== GENERATOR_RENDER_VERSION) return { output: {} }

    await withWarmTransaction(payload, async (lockReq) => {
      await takeAdvisoryLock(lockReq, 'warmLessonPlans')
      const { startedAt = Date.now(), afterPlanId = 0 } = input
      let { built = 0, cached = 0 } = input
      const {
        docs: [plan, nextPlan],
      } = await payload.find({
        collection: 'lesson-plans',
        select: { officialVersion: true },
        where: { id: { greater_than: afterPlanId }, officialVersion: { exists: true } },
        sort: 'id',
        limit: 2,
        depth: 0,
        pagination: false,
        overrideAccess: true,
      })

      const versionId = relId(plan?.officialVersion)
      if (versionId != null) {
        const outcome = await warmOfficialPage(req, versionId)
        if (outcome === 'built') built++
        if (outcome === 'cached') cached++
      }

      // Payload waits for the whole claimed batch before its next tick. Give the runner a chance
      // to claim interactive exports and other waiting jobs between individual page renders.
      if (plan && nextPlan) {
        await payload.jobs.queue({
          task: WARM_LESSON_PLANS_SLUG,
          queue: 'default',
          input: {
            renderVersion: input.renderVersion,
            afterPlanId: plan.id,
            startedAt,
            built,
            cached,
          },
          req: lockReq,
        })
      } else {
        payload.logger.info(
          { built, cached, durationMs: Date.now() - startedAt },
          'warmLessonPlans finished',
        )
      }
    })
    return { output: {} }
  },
}

async function warmOfficialPage(req: PayloadRequest, versionId: number) {
  const { payload } = req
  const cached = await readCachedVersionSections(payload, versionId)
  if (!cached) {
    try {
      await renderVersionSectionsCached(payload, versionId)
    } catch (error) {
      // generateForVersion's trusted findByID reports a deleted row as Payload's NotFound.
      const err = error as { name?: string; status?: number } | null
      if (err?.name !== 'NotFound' || err.status !== 404) throw error
      payload.logger.info({ versionId }, 'warmLessonPlans skipped — version no longer exists')
      return
    }
  }
  await prewarmVersionArtifacts(req, versionId)
  return cached ? 'cached' : 'built'
}

async function withWarmTransaction(payload: Payload, work: (req: PayloadRequest) => Promise<void>) {
  // The job runner can share its request across a batch. Only the warmer owns this transaction.
  const req = await createLocalReq({}, payload)
  try {
    await initTransaction(req)
    await work(req)
    await commitTransaction(req)
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

/** Best-effort boot enqueue. A claimed row may outlive its worker, so look for a live lock. */
export async function enqueueWarmLessonPlans(payload: Payload): Promise<void> {
  try {
    await withWarmTransaction(payload, async (req) => {
      if (!(await tryAdvisoryLock(req, 'warmLessonPlans'))) return
      const db = await txDb(req, { requireTransaction: true })
      const waiting = await db.execute(sql`
        SELECT 1 FROM "payload_jobs"
        WHERE "task_slug" = ${WARM_LESSON_PLANS_SLUG}
          AND "queue" = 'default'
          AND "processing" IS FALSE
          AND "completed_at" IS NULL
          AND "has_error" IS NOT TRUE
          AND "input" ->> 'renderVersion' = ${String(GENERATOR_RENDER_VERSION)}
        LIMIT 1
      `)
      if (!rowsOf(waiting).length) {
        await payload.jobs.queue({
          task: WARM_LESSON_PLANS_SLUG,
          queue: 'default',
          input: { renderVersion: GENERATOR_RENDER_VERSION },
          req,
        })
      }
    })
  } catch (err) {
    payload.logger.error({ err }, 'warmLessonPlans enqueue failed')
    captureException(err, { job: WARM_LESSON_PLANS_SLUG })
  }
}
