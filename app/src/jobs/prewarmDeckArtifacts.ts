/**
 * Presentation prewarm (issue 653): the deck counterpart of `prewarmVersionArtifacts`. After an
 * upload writes Official presentations, or a presentation version is made Official, one
 * `prewarmDeckArtifacts` job per deck version renders its PowerPoint and PDF into the artifact
 * cache through the shared `deckRenderer`, so the single downloads and the all-presentations ZIP
 * find them ready.
 *
 * WHAT QUEUES THEM. The upload paths (Upload ARES files and deck import) after their commit, for every
 * deck version they wrote and for the Official deck of every lesson whose picture changed (a new picture
 * file changes the render inputs). The make-official endpoint after its commit. And the Decks
 * `afterChange` hook (`prewarmOfficialDeck`) for any other signed-in write that moves the Official
 * pointer, such as the admin form. A deck version that already has a job waiting is not queued again.
 *
 * PRIORITY. These jobs sit on the `default` queue under the same runner and `jobs.limit` as the
 * lesson-plan prewarm, so the `interactive` lesson exports still run first (JOB_QUEUE_PROCESSING_ORDER).
 * A presentation download is rendered inside its own request and never waits for this queue; the job
 * deliberately does NOT take one of the request conversion slots (`runWithConversionSlot`), so
 * background work can never make a teacher's click answer "Downloads are busy". Instead, before each
 * render the job waits until no request holds a slot (`waitForRequestConversions`), so a teacher's
 * conversion is not queued in LibreOffice behind background work that started after it.
 *
 * The render uses the plan's Official version, the one the lesson plan page shows by default.
 * A deck version that is gone, no longer Official, or whose lesson the Official plan no longer has is
 * a logged no-op, like a vanished version in `generateVersionArtifact`.
 *
 * TRUST: a system path. It only fills the cache; every download still checks the caller.
 */
import type { CollectionAfterChangeHook, Payload, TaskConfig, Where } from 'payload'
import { sql } from '@payloadcms/db-postgres'

import { deckVersionRenderer } from '../decks/renderVersion'
import { waitForRequestConversions } from '../lib/conversionLimit'
import { captureException } from '../lib/errorTracking'
import { enqueueDetached } from '../lib/enqueue'
import { relId } from '../lib/relId'
import { poolDb, rowsOf } from '../lib/txDb'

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
      // Requests first: wait before each render while a teacher's conversion is running.
      await waitForRequestConversions()
      await renderer.file('pptx')
      await waitForRequestConversions()
      await renderer.file('pdf')
      return { output: {} }
    } catch (err) {
      payload.logger.error({ err, deckVersionId }, 'prewarmDeckArtifacts failed')
      captureException(err, { job: 'prewarmDeckArtifacts', deckVersionId })
      throw err
    }
  },
}

/** A lesson's presentation pictures are stored per lesson plan and lesson number. */
export type DeckLesson = { lessonPlan: number; lessonNumber: number }

/**
 * Queue one prewarm job per deck version: the `versions` given, plus the Official version of each
 * deck for the `lessons` given (lessons whose pictures changed). Call it after the write has
 * committed: the job reads the version on its own connection. A version whose job is still waiting
 * to be claimed is skipped; a claimed one may have read the data before the commit, so it is queued
 * again. Never throws, like `prewarmVersionArtifacts`: a failed enqueue only means the first
 * download renders the files itself.
 */
export async function prewarmDeckArtifacts(
  payload: Payload,
  { versions = [], lessons = [] }: { versions?: number[]; lessons?: DeckLesson[] },
) {
  try {
    const ids = new Set(versions)
    if (lessons.length) {
      const { docs } = await payload.find({
        collection: 'decks',
        where: {
          and: [
            { officialVersion: { exists: true } },
            {
              or: lessons.map(({ lessonPlan, lessonNumber }): Where => ({
                lessonPlan: { equals: lessonPlan },
                lessonNumber: { equals: lessonNumber },
              })),
            },
          ],
        },
        select: { officialVersion: true },
        pagination: false,
        depth: 0,
        overrideAccess: true,
      })
      for (const deck of docs) {
        const id = relId(deck.officialVersion)
        if (id != null) ids.add(id)
      }
    }
    if (!ids.size) return
    const waiting = rowsOf(
      await poolDb(payload).execute(sql`
        SELECT "input" ->> 'deckVersionId' AS "id" FROM "payload_jobs"
        WHERE "task_slug" = ${PREWARM_DECK_ARTIFACTS_SLUG}
          AND "processing" IS FALSE
          AND "completed_at" IS NULL
          AND "has_error" IS NOT TRUE
      `),
    ).map(({ id }) => Number(id))
    for (const id of waiting) ids.delete(id)
    for (const deckVersionId of ids) {
      await enqueueDetached(payload, {
        task: PREWARM_DECK_ARTIFACTS_SLUG,
        input: { deckVersionId },
      })
    }
  } catch (err) {
    payload.logger.error({ err, versions, lessons }, 'prewarmDeckArtifacts enqueue failed')
    captureException(err, { job: 'prewarmDeckArtifacts' })
  }
}

/**
 * Decks `afterChange`: prewarm the new Official version whenever a signed-in write moves the pointer,
 * the counterpart of the lesson plans' `prewarmOfficialArtifacts`. This runs inside the write's
 * transaction, so a job claimed before the commit finds the old pointer and skips; the endpoints that
 * own a transaction therefore also queue after their commit.
 */
export const prewarmOfficialDeck: CollectionAfterChangeHook = async ({ doc, previousDoc, req }) => {
  if (!req.user) return doc
  const id = relId((doc as { officialVersion?: unknown }).officialVersion)
  const before = relId((previousDoc as { officialVersion?: unknown } | undefined)?.officialVersion)
  if (id != null && id !== before) await prewarmDeckArtifacts(req.payload, { versions: [id] })
  return doc
}
