/**
 * GET /api/lesson-plan-presentations/:planVersionId?as=pdf|pptx — every Official presentation of a
 * lesson plan version in one ZIP, in lesson order (issue 653, the Share menu's "Download all
 * presentations" rows).
 *
 * Same gates as the single download (`downloadDeck.ts`): signed in, the plan version and each deck
 * version read with the caller's access, the export rate limit and one conversion slot on a cache
 * miss. Each file comes from the shared `deckRenderer`, so a deck already prepared by a single
 * download or by the background prewarm (`jobs/prewarmDeckArtifacts.ts`) is not rendered again.
 */
import { APIError, type Endpoint } from 'payload'
import JSZip from 'jszip'

import { DECK_RENDER_VERSION, deckVersionRenderer } from '../decks/renderVersion'
import { artifactKey } from '../generator/artifactCache'
import { PdfConversionError } from '../generator/docxToPdf'
import { safePrefix } from '../generator/exportArtifacts'
import { runWithConversionSlot } from '../lib/conversionLimit'
import { enforceUserRateLimit } from '../lib/rateLimit'
import { findReadablePlan, findReadableVersion } from '../lib/readBundle'
import { relId } from '../lib/relId'

export const downloadPlanDecksEndpoint: Endpoint = {
  path: '/lesson-plan-presentations/:id',
  method: 'get',
  handler: async (req) => {
    const { payload, user } = req
    if (!user) throw new APIError('Sign in to download presentations.', 401)
    const planVersionId = relId(req.routeParams?.id)
    if (!planVersionId) throw new APIError('Lesson plan not found.', 404)
    const kind = req.query?.as
    if (kind !== 'pptx' && kind !== 'pdf') throw new APIError('Choose PowerPoint or PDF.', 400)

    const planVersion = await findReadableVersion(payload, { id: planVersionId, req, user })
    const planId = relId(planVersion?.lessonPlan)
    const plan = planId ? await findReadablePlan(payload, { id: planId, req, user }) : null
    if (!planVersion || !planId || !plan) throw new APIError('Lesson plan not found.', 404)

    // The decks the lesson plan page shows for this version: Official, same sub-strand, and a
    // lesson this version has.
    const substrandId = planVersion.meta?.substrand_id?.trim()
    const lessons = new Set(planVersion.lessons?.map(({ number }) => number))
    const { docs: decks } = substrandId
      ? await payload.find({
          collection: 'decks',
          where: {
            lessonPlan: { equals: planId },
            substrandId: { equals: substrandId },
            officialVersion: { exists: true },
          },
          sort: 'lessonNumber',
          pagination: false,
          depth: 0,
          overrideAccess: false,
          req,
        })
      : { docs: [] }
    const shown = decks.filter((deck) => lessons.has(deck.lessonNumber))
    const versionIds = shown.map((deck) => relId(deck.officialVersion)).filter((id) => id != null)
    const { docs: versions } = versionIds.length
      ? await payload.find({
          collection: 'deck-versions',
          where: { id: { in: versionIds } },
          pagination: false,
          depth: 0,
          overrideAccess: false,
          req,
        })
      : { docs: [] }
    const entries = shown.flatMap((deck) => {
      const version = versions.find(
        ({ id, deck: owner }) => id === relId(deck.officialVersion) && relId(owner) === deck.id,
      )
      return version ? [{ deck, version }] : []
    })
    if (!entries.length) throw new APIError('This lesson plan has no presentations.', 404)

    const prefix = safePrefix(planVersion.meta?.filePrefix)
    const renderers = await Promise.all(
      entries.map(async ({ deck, version }) => ({
        name: `${prefix}_L${deck.lessonNumber}_Slides.${kind}`,
        renderer: await deckVersionRenderer(req, {
          planId,
          lessonNumber: deck.lessonNumber,
          version,
          planVersion,
        }),
      })),
    )
    // Every deck's render scope names its deck version, this plan version, its pictures and
    // DECK_RENDER_VERSION, so any change to what is inside gives a new key.
    const key = artifactKey({
      scope: `deck-zip:${DECK_RENDER_VERSION}:plan-version:${planVersion.id}:${renderers
        .map(({ renderer }) => renderer.slidesScope)
        .join('|')}`,
      kind: 'zip',
      doc: `presentations-${kind}`,
    })
    const { readCache, writeCache } = renderers[0]!.renderer

    const cached = await readCache(key)
    let bytes = cached
    if (!bytes) {
      const limited = await enforceUserRateLimit(req, 'export')
      if (limited) return limited
      try {
        bytes = await runWithConversionSlot(async () => {
          const zip = new JSZip()
          // One at a time: the slot stands for one conversion's worth of the PDF engine.
          for (const { name, renderer } of renderers) {
            zip.file(name, await renderer.file(kind), { date: renderer.timestamp })
          }
          const built = await zip.generateAsync({ type: 'nodebuffer' })
          await writeCache(key, built)
          return built
        })
      } catch (err) {
        payload.logger.error(
          { err, planVersionId: planVersion.id, kind },
          'All-presentations download failed',
        )
        if (err instanceof PdfConversionError) {
          throw new APIError('Could not make a PDF of these presentations. Try again.', 502)
        }
        throw new APIError('Could not prepare these presentations.', 500)
      }
    }
    if (!bytes) throw new APIError('Downloads are busy. Try again in a moment.', 503)

    return new Response(new Uint8Array(bytes), {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${prefix}_Slides_${kind}.zip"`,
        'Content-Length': String(bytes.length),
        'X-Artifact-Cache': cached ? 'HIT' : 'MISS',
      },
    })
  },
}
