/**
 * Presentation prewarm (issue 653): the deck counterpart of `prewarmVersionArtifacts`. After an
 * upload writes Official presentations, or a presentation version is made Official, one
 * `prewarmDeckArtifacts` job per deck version renders its PowerPoint and PDF into the artifact
 * cache through the shared `deckRenderer`, so the single downloads and the all-presentations ZIP
 * find them ready.
 *
 * WHAT QUEUES THEM. The upload paths (Upload ARES files and deck import) after their commit, for every
 * deck version they wrote and for each Official deck whose spec names a picture the upload changed (a
 * new picture file changes the render inputs). The make-official endpoint after its commit. And the
 * Decks `afterChange` hook (`prewarmOfficialDeck`) for any other signed-in write that moves the
 * Official pointer, such as the admin form. A deck version that already has a job waiting is not
 * queued again.
 *
 * PRIORITY. These jobs sit on the `default` queue under the same runner and `jobs.limit` as the
 * lesson-plan prewarm, so the `interactive` lesson exports are claimed first
 * (JOB_QUEUE_PROCESSING_ORDER). A presentation download is rendered inside its own request and never
 * waits for this queue; the job deliberately does NOT take one of the request conversion slots
 * (`runWithConversionSlot`), so background work can never make a teacher's click answer "Downloads
 * are busy". Instead, before each render the job steps aside when a teacher's work is waiting: a
 * request holding a conversion slot, or an unfinished `interactive` export job (waiting or running).
 * It then queues
 * itself again a few seconds later and ends at once, rather than waiting inside the runner's batch:
 * Payload claims no new job until the whole batch has finished, so a waiting prewarm would hold up
 * the teacher's export behind it. A PowerPoint already rendered stays cached, so the retry only does
 * what is left.
 *
 * The job renders the deck version it is given, whether or not it is still Official, against the
 * plan's Official version (the one the lesson plan page shows by default). It does not re-check the
 * Official pointer: the Decks hook queues inside the pointer's transaction, so a job claimed before
 * that commit would read the old pointer and skip. A version that is no longer Official only costs
 * one wasted render. A deck version that is gone, or whose lesson the Official plan no longer has, is
 * a logged no-op, like a vanished version in `generateVersionArtifact`.
 *
 * TRUST: a system path. It only fills the cache; every download still checks the caller.
 */
import type { CollectionAfterChangeHook, Payload, TaskConfig, Where } from 'payload'
import { sql } from '@payloadcms/db-postgres'

import type { DeckArtKey } from '../decks/art'
import { deckVersionRenderer } from '../decks/renderVersion'
import { deckArtIds } from '../decks/spec'
import { readDeckSpec } from '../decks/storage'
import { isObject } from '../ingest/resourceLinks'
import { requestConversionsActive } from '../lib/conversionLimit'
import { captureException } from '../lib/errorTracking'
import { enqueueDetached } from '../lib/enqueue'
import { relId } from '../lib/relId'
import { poolDb, rowsOf } from '../lib/txDb'
import { INTERACTIVE_EXPORT_QUEUE } from './generateVersionArtifact'

export const PREWARM_DECK_ARTIFACTS_SLUG = 'prewarmDeckArtifacts' as const

export interface PrewarmDeckArtifactsInput {
  deckVersionId: number
}

/** How long a job that stepped aside for a teacher waits before the runner may claim it again. */
export const PREWARM_DEFER_MS = 5_000

/**
 * True while a teacher's work should go first: a request is converting, or an `interactive` export
 * job is unfinished, whether still waiting or already claimed. A claimed export can run in the same
 * batch as this job and still be building its Word file; converting now would put this job's slides
 * ahead of its PDF in LibreOffice, which converts one file at a time.
 */
async function teacherWorkWaiting(payload: Payload): Promise<boolean> {
  if (requestConversionsActive()) return true
  const waiting = await poolDb(payload).execute(sql`
    SELECT 1 FROM "payload_jobs"
    WHERE "queue" = ${INTERACTIVE_EXPORT_QUEUE}
      AND "completed_at" IS NULL
      AND "has_error" IS NOT TRUE
    LIMIT 1
  `)
  return rowsOf(waiting).length > 0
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
      if (!version || !deck) return skip('the presentation version is gone')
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
      for (const kind of ['pptx', 'pdf'] as const) {
        if (await teacherWorkWaiting(payload)) {
          // Teachers first: end now so the runner can claim their work, and come back later.
          await prewarmDeckArtifacts(payload, {
            versions: [deckVersionId],
            waitUntil: new Date(Date.now() + PREWARM_DEFER_MS),
          })
          return skip('deferred while a teacher is downloading')
        }
        await renderer.file(kind)
      }
      return { output: {} }
    } catch (err) {
      payload.logger.error({ err, deckVersionId }, 'prewarmDeckArtifacts failed')
      captureException(err, { job: 'prewarmDeckArtifacts', deckVersionId })
      throw err
    }
  },
}

/**
 * Queue one prewarm job per deck version: the `versions` given, plus the Official version of each
 * deck whose spec names one of the changed `pictures` (by lesson plan, lesson number and art id).
 * Call it after the write has committed: the job reads the version on its own connection. A version
 * whose job is still waiting to be claimed is skipped; a claimed one may have read the data before
 * the commit, so it is queued again. `waitUntil` delays the new jobs. Never throws, like
 * `prewarmVersionArtifacts`: a failed enqueue only means the first download renders the files itself.
 */
export async function prewarmDeckArtifacts(
  payload: Payload,
  {
    versions = [],
    pictures = [],
    waitUntil,
  }: { versions?: number[]; pictures?: DeckArtKey[]; waitUntil?: Date },
) {
  try {
    const ids = new Set(versions)
    for (const id of await officialVersionsUsing(payload, pictures)) ids.add(id)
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
        waitUntil,
      })
    }
  } catch (err) {
    payload.logger.error({ err, versions, pictures }, 'prewarmDeckArtifacts enqueue failed')
    captureException(err, { job: 'prewarmDeckArtifacts' })
  }
}

/** The Official deck versions, among the pictures' lessons, whose spec names one of the pictures. */
async function officialVersionsUsing(payload: Payload, pictures: DeckArtKey[]): Promise<number[]> {
  if (!pictures.length) return []
  const read = { pagination: false, depth: 0, overrideAccess: true } as const
  const { docs: decks } = await payload.find({
    collection: 'decks',
    where: {
      and: [
        { officialVersion: { exists: true } },
        {
          or: pictures.map(({ lessonPlan, lessonNumber }): Where => ({
            lessonPlan: { equals: lessonPlan },
            lessonNumber: { equals: lessonNumber },
          })),
        },
      ],
    },
    select: { officialVersion: true, lessonPlan: true, lessonNumber: true },
    ...read,
  })
  const lessonOf = new Map(
    decks.map((deck) => [
      relId(deck.officialVersion)!,
      `${relId(deck.lessonPlan)}:${deck.lessonNumber}`,
    ]),
  )
  if (!lessonOf.size) return []
  const changed = new Set(pictures.map((p) => `${p.lessonPlan}:${p.lessonNumber}:${p.artId}`))
  const { docs: versions } = await payload.find({
    collection: 'deck-versions',
    where: { id: { in: [...lessonOf.keys()] } },
    select: { spec: true },
    ...read,
  })
  return versions
    .filter(({ id, spec }) => {
      const raw = readDeckSpec(spec)
      if (!isObject(raw)) return false
      return [...deckArtIds(raw)].some((artId) => changed.has(`${lessonOf.get(id)}:${artId}`))
    })
    .map(({ id }) => id)
}

/**
 * Decks `afterChange`: prewarm the new Official version whenever a signed-in write moves the pointer,
 * the counterpart of the lesson plans' `prewarmOfficialArtifacts`. This runs inside the write's
 * transaction, before the pointer commits; that is safe because the job renders the version it is
 * given without re-checking the pointer (see the top of this file).
 */
export const prewarmOfficialDeck: CollectionAfterChangeHook = async ({ doc, previousDoc, req }) => {
  if (!req.user) return doc
  const id = relId((doc as { officialVersion?: unknown }).officialVersion)
  const before = relId((previousDoc as { officialVersion?: unknown } | undefined)?.officialVersion)
  if (id != null && id !== before) await prewarmDeckArtifacts(req.payload, { versions: [id] })
  return doc
}
