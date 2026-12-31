/**
 * Presentation prewarm (issue 653): the deck counterpart of `prewarmVersionArtifacts`. After an
 * upload writes Official presentations, or a presentation version is made Official, one
 * `prewarmDeckArtifacts` job per deck version renders its PowerPoint and PDF into the artifact
 * cache through the shared `deckRenderer`, so the single downloads and the all-presentations ZIP
 * find them ready.
 *
 * WHAT QUEUES THEM. Upload ARES files after it commits, for every deck version it wrote and for
 * each Official deck whose spec names a picture the upload changed (a
 * new picture file changes the render inputs). The make-official endpoint after its commit. And the
 * Decks `afterChange` hook (`prewarmOfficialDeck`) for any other signed-in write that moves the
 * Official pointer, such as the admin form. A deck version that already has a job waiting is not
 * queued again.
 *
 * PRIORITY. The same rules as the lesson-plan prewarm: these jobs sit on the `default` queue under
 * the same runner and `jobs.limit`, so the `interactive` lesson exports are claimed first
 * (JOB_QUEUE_PROCESSING_ORDER) and at most `jobs.limit` background renders run at once. A
 * presentation download is rendered inside its own request and never waits for this queue, only for
 * its turn with the deck builder, which makes two presentations at once (`decks/index.ts`); the job
 * deliberately does NOT take one of the request conversion slots (`runWithConversionSlot`), so
 * background work can never make a teacher's click answer "Downloads are busy".
 *
 * The job renders the deck version it is given, whether or not it is still Official, against the
 * plan's Official version (the one the lesson plan page shows by default). It does not re-check the
 * Official pointer: the Decks hook queues inside the pointer's transaction, so a job claimed before
 * that commit would read the old pointer and skip. A version that is no longer Official only costs
 * one wasted render. A deck version that is gone, or whose lesson the Official plan no longer has, is
 * a logged no-op, like a vanished version in `generateVersionArtifact`.
 *
 * A version an upload REPLACED (issue 770) is skipped: replaced versions are never prewarmed.
 *
 * TRUST: a system path. It only fills the cache; every download still checks the caller.
 */
import type { CollectionAfterChangeHook, Payload, TaskConfig, Where } from 'payload'
import { sql } from '@payloadcms/db-postgres'

import type { DeckArtKey } from '../decks/art'
import { deckVersionRenderer } from '../decks/renderVersion'
import { deckArtIds } from '../decks/spec'
import { readDeckSpec } from '../decks/storage'
import {
  deckPrewarmQueuedForRender,
  hasArtifact,
  markDeckPrewarmQueuedForRender,
  prewarmArtifacts,
} from '../generator/artifactCache'
import { isObject } from '../ingest/resourceLinks'
import { recordSetupCapacitySkip } from '../ingest/schoolSetup/preparation'
import { captureException } from '../lib/errorTracking'
import { enqueueDetached } from '../lib/enqueue'
import { deckOnPlanVersion } from '../lib/derivedLessonEffects'
import { distinctIds, relId } from '../lib/relId'
import { startRenderTimings } from '../lib/renderTimings'
import { poolDb, rowsOf } from '../lib/txDb'

const PREWARM_DECK_ARTIFACTS_SLUG = 'prewarmDeckArtifacts' as const
const ESTIMATED_DECK_BYTES = 5 * 1024 * 1024 // PowerPoint and PDF together

interface PrewarmDeckArtifactsInput {
  deckVersionId: number
}

export const prewarmDeckArtifactsTask: TaskConfig<{
  input: PrewarmDeckArtifactsInput
  output: object
}> = {
  slug: PREWARM_DECK_ARTIFACTS_SLUG,
  retries: 0,
  inputSchema: [{ name: 'deckVersionId', type: 'number', required: true }],
  handler: async ({ input, req, job }) => {
    const { deckVersionId } = input
    const { payload } = req
    const timings = startRenderTimings(PREWARM_DECK_ARTIFACTS_SLUG)
    let outcome = 'skipped'
    let pptxReady = false
    let pdfReady = false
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
      // Issue 770: a version replaced while its job waited is never prewarmed; its files may be
      // dropped. A Site administrator's own download still renders it on request.
      if (version.replacedAt) return skip('the presentation version was replaced')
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
      const shown = planVersion && deckOnPlanVersion(deck, planVersion)
      if (!planVersion || !shown) {
        return skip('the Official lesson plan does not have this lesson')
      }
      const renderer = await deckVersionRenderer(req, {
        planId,
        lessonNumber: shown.lessonNumber,
        version,
        planVersion,
      })
      // Before the space check: preparation never evicts, so files nothing reads would stay in the way.
      await renderer.dropFilesWithoutIds()
      if ((await hasArtifact(renderer.pptxKey)) && (await hasArtifact(renderer.pdfKey))) {
        outcome = 'cached'
        return { output: {} }
      }
      const prepared = await prewarmArtifacts(ESTIMATED_DECK_BYTES, async () => {
        // The PDF is made from the PowerPoint, so this order renders each file at most once.
        await timings.time('pptx', () => renderer.file('pptx'))
        pptxReady = true
        await timings.time('pdf', () => renderer.file('pdf'))
        pdfReady = true
      })
      if (!prepared) {
        outcome = 'cache-full'
        await recordSetupCapacitySkip(payload, job?.meta)
        return skip('cache full')
      }
      outcome = 'prepared'
      return { output: {} }
    } catch (err) {
      outcome = 'failed'
      payload.logger.error({ err, deckVersionId }, 'prewarmDeckArtifacts failed')
      captureException(err, { job: 'prewarmDeckArtifacts', deckVersionId })
      throw err
    } finally {
      timings.report(payload.logger, { deckVersionId, outcome, pptxReady, pdfReady })
    }
  },
}

/**
 * Queue one prewarm job per deck version: the `versions` given, plus the Official version of each
 * deck whose spec names one of the changed `pictures` (by lesson plan, lesson number and art id).
 * Call it after the write has committed: the job reads the version on its own connection. A version
 * whose job is still waiting to be claimed is skipped; a claimed one may have read the data before
 * the commit, so it is queued again. Logs and returns false on failure, so callers can retry even if
 * some of the inserts succeeded. Upload and promotion can still finish after an enqueue failure.
 */
export async function prewarmDeckArtifacts(
  payload: Payload,
  {
    versions = [],
    pictures = [],
    setupMaterialsJobId,
  }: { versions?: number[]; pictures?: DeckArtKey[]; setupMaterialsJobId?: number },
): Promise<boolean> {
  try {
    const ids = new Set(versions)
    for (const id of await officialVersionsUsing(payload, pictures)) ids.add(id)
    if (!ids.size) return true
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
        meta: setupMaterialsJobId ? { setupMaterialsJobId } : undefined,
      })
    }
    return true
  } catch (err) {
    payload.logger.error({ err, versions, pictures }, 'prewarmDeckArtifacts enqueue failed')
    captureException(err, { job: 'prewarmDeckArtifacts' })
    return false
  }
}

/** Resume a start-up pass until every Official presentation has been queued. */
export async function prewarmOfficialDecksForRender(
  payload: Payload,
  stamp: string,
): Promise<void> {
  try {
    if (await deckPrewarmQueuedForRender(stamp)) return
    const { docs } = await payload.find({
      collection: 'decks',
      where: { officialVersion: { exists: true } },
      select: { officialVersion: true },
      depth: 0,
      pagination: false,
      overrideAccess: true,
    })
    const versions = distinctIds(docs.map((deck) => relId(deck.officialVersion)))
    if (await prewarmDeckArtifacts(payload, { versions })) {
      await markDeckPrewarmQueuedForRender(stamp)
    }
  } catch (err) {
    payload.logger.error({ err }, 'Could not queue Official presentations at start-up')
    captureException(err, { job: PREWARM_DECK_ARTIFACTS_SLUG })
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
 * Set in a Decks write's `context` by a caller that queues the prewarm itself after its commit
 * (Upload ARES files or make-official), so the hook below does not queue it as well.
 * Payload merges `context` into the shared request, so the caller removes it after the write.
 */
export const PREWARM_AFTER_COMMIT = 'prewarmDeckAfterCommit'

/**
 * Decks `afterChange`: prewarm the new Official version whenever a signed-in write moves the pointer,
 * the counterpart of the lesson plans' `prewarmOfficialArtifacts`, for writes with no post-commit
 * enqueue of their own, such as the admin form. This runs inside the write's transaction, before the
 * pointer commits; the job renders the version it is given without re-checking the pointer (see the
 * top of this file). A caller that queues after its commit sets `PREWARM_AFTER_COMMIT`: a new
 * version is not readable until then, so a job claimed early would skip and the version would take
 * two queue entries.
 */
export const prewarmOfficialDeck: CollectionAfterChangeHook = async ({
  doc,
  previousDoc,
  req,
  context,
}) => {
  if (!req.user || context?.[PREWARM_AFTER_COMMIT]) return doc
  const id = relId((doc as { officialVersion?: unknown }).officialVersion)
  const before = relId((previousDoc as { officialVersion?: unknown } | undefined)?.officialVersion)
  if (id != null && id !== before) await prewarmDeckArtifacts(req.payload, { versions: [id] })
  return doc
}
