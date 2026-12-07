/**
 * Presentation prewarm (issue 653): the deck counterpart of `prewarmVersionArtifacts`. After an
 * upload writes Official presentations, or a presentation version is made Official, one
 * `prewarmDeckArtifacts` job per deck version renders its PowerPoint and PDF into the artifact
 * cache through the shared `deckRenderer`, so the single downloads and the all-presentations ZIP
 * find them ready.
 *
 * PRIORITY. These jobs sit on the `default` queue under the same runner and `jobs.limit` as the
 * lesson-plan prewarm, so the `interactive` lesson exports still run first (JOB_QUEUE_PROCESSING_ORDER).
 * A presentation download is rendered inside its own request and never waits for this queue; the job
 * deliberately does NOT take one of the request conversion slots (`runWithConversionSlot`), so
 * background work can never make a teacher's click answer "Downloads are busy".
 *
 * The render uses the plan's Official version, the one the lesson plan page shows by default.
 * A deck version that is gone, no longer Official, or whose lesson the Official plan no longer has is
 * a logged no-op, like a vanished version in `generateVersionArtifact`.
 *
 * TRUST: a system path. It only fills the cache; every download still checks the caller.
 */
import type { Payload, TaskConfig } from 'payload'

import { deckVersionRenderer } from '../decks/renderVersion'
import { captureException } from '../lib/errorTracking'
import { enqueueDetached } from '../lib/enqueue'
import { relId } from '../lib/relId'

export const PREWARM_DECK_ARTIFACTS_SLUG = 'prewarmDeckArtifacts' as const

export interface PrewarmDeckArtifactsInput {
  deckVersionId: number
}

export const prewarmDeckArtifactsTask: TaskConfig<{
  input: PrewarmDeckArtifactsInput
  output: object
}> = {
  slug: PREWARM_DECK_ARTIFACTS_SLUG,
  retries: 0,
  inputSchema: [{ name: 'deckVersionId', type: 'number', required: true }],
  handler: async ({ input, req }) => {
    const { deckVersionId } = input
    const { payload } = req
    const skip = (reason: string) => {
      payload.logger.info({ deckVersionId }, `prewarmDeckArtifacts skipped: ${reason}`)
      return { output: {} }
    }
    try {
      const read = { depth: 0, disableErrors: true, overrideAccess: true, req } as const
      const version = await payload.findByID({
        collection: 'deck-versions',
        id: deckVersionId,
        ...read,
      })
      const deck =
        version &&
        (await payload.findByID({ collection: 'decks', id: relId(version.deck)!, ...read }))
      if (!version || !deck || relId(deck.officialVersion) !== version.id) {
        return skip('the presentation version is gone or no longer Official')
      }
      const planId = relId(deck.lessonPlan)!
      const plan = await payload.findByID({ collection: 'lesson-plans', id: planId, ...read })
      const planVersionId = relId(plan?.officialVersion)
      const planVersion = planVersionId
        ? await payload.findByID({
            collection: 'lesson-bundle-versions',
            id: planVersionId,
            ...read,
          })
        : null
      if (
        !planVersion ||
        planVersion.meta?.substrand_id?.trim() !== deck.substrandId ||
        !planVersion.lessons?.some(({ number }) => number === deck.lessonNumber)
      ) {
        return skip('the Official lesson plan does not have this lesson')
      }
      const renderer = await deckVersionRenderer(req, {
        planId,
        lessonNumber: deck.lessonNumber,
        version,
        planVersion,
      })
      // The PDF is made from the PowerPoint, so this order renders each file at most once.
      await renderer.file('pptx')
      await renderer.file('pdf')
      return { output: {} }
    } catch (err) {
      payload.logger.error({ err, deckVersionId }, 'prewarmDeckArtifacts failed')
      captureException(err, { job: 'prewarmDeckArtifacts', deckVersionId })
      throw err
    }
  },
}

/**
 * Queue one prewarm job per deck version. Call it after the write has committed: the job reads the
 * version on its own connection. Never throws, like `prewarmVersionArtifacts`: a failed enqueue only
 * means the first download renders the files itself.
 */
export async function prewarmDeckArtifacts(payload: Payload, deckVersionIds: number[]) {
  for (const deckVersionId of new Set(deckVersionIds)) {
    try {
      await enqueueDetached(payload, {
        task: PREWARM_DECK_ARTIFACTS_SLUG,
        input: { deckVersionId },
      })
    } catch (err) {
      payload.logger.error({ err, deckVersionId }, 'prewarmDeckArtifacts enqueue failed')
      captureException(err, { job: 'prewarmDeckArtifacts', deckVersionId })
    }
  }
}
