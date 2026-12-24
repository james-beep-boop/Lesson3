import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import {
  deckDownloadArtifacts,
  deckDownloadFilename,
  deckDownloadMime,
} from '../decks/downloadArtifacts'
import { DeckBuildError } from '../decks'
import { storedDeckSpec } from '../decks/renderVersion'
import { readDeckAids } from '../decks/storage'
import { bestEffortArtifact, getArtifact } from '../generator/artifactCache'
import { PdfConversionError } from '../generator/docxToPdf'
import { isObject } from '../ingest/resourceLinks'
import { runWithConversionSlot } from '../lib/conversionLimit'
import { enforceUserRateLimit } from '../lib/rateLimit'
import { findReadablePlan, findReadableVersion } from '../lib/readBundle'
import { deckOnPlanVersion } from '../lib/derivedLessonEffects'
import { relId } from '../lib/relId'
import { isStaffUser, staffUser } from '../access'
import { countUsage, lessonKeyAt } from '../lib/usageCounts'

/**
 * The presentation version a request names, with the lesson plan version it is shown with: the
 * deck (`:id`), `?deckVersion=` (default its Official version) and `?planVersion=` (default the plan's
 * Official version), each read with the caller's access. Shared by the download and by the email of
 * one presentation (`emailVersion.ts`, issue 654), so both refuse exactly the same requests.
 */
export async function authorizeDeckRequest(req: PayloadRequest) {
  if (!isStaffUser(req.user)) throw new APIError('Sign in to download presentations.', 401)
  const id = relId(req.routeParams?.id)
  if (!id) throw new APIError('Presentation not found.', 404)
  const requestedVersion = relId(req.query?.planVersion)
  const requestedDeckVersion = relId(req.query?.deckVersion)
  if (req.query?.planVersion !== undefined && !requestedVersion) {
    throw new APIError('Choose a lesson plan version.', 400)
  }

  if (req.query?.deckVersion !== undefined && !requestedDeckVersion) {
    throw new APIError('Choose a presentation version.', 400)
  }
  return readDeckBuildInputs(req, {
    deckId: id,
    deckVersionId: requestedDeckVersion,
    planVersionId: requestedVersion,
  })
}

/**
 * The inputs of a deck build, each read with the caller's access: the deck, its version (default its
 * Official version) and the lesson plan version (default the plan's Official version). Also used to
 * build an unsaved edit of a version and to check a save (`deckSlidePreview.ts`, issue 656), so they
 * use what a download would. A 404 names what is missing.
 */
export async function readDeckBuildInputs(
  req: PayloadRequest,
  {
    deckId: id,
    deckVersionId: requestedDeckVersion,
    planVersionId: requestedVersion,
  }: { deckId: number; deckVersionId: number | null; planVersionId: number | null },
) {
  const { payload } = req
  const user = staffUser(req.user)
  if (!user) throw new APIError('Sign in to download presentations.', 401)
  const deck = await payload.findByID({
    collection: 'decks',
    id,
    depth: 0,
    overrideAccess: false,
    disableErrors: true,
    req,
  })
  const deckVersionId = requestedDeckVersion ?? relId(deck?.officialVersion)
  const planId = relId(deck?.lessonPlan)
  if (!deck || !deckVersionId || !planId) throw new APIError('Presentation not found.', 404)

  const plan = await findReadablePlan(payload, { id: planId, req, user })
  const planVersionId = requestedVersion ?? relId(plan?.officialVersion)
  if (!plan || !planVersionId) throw new APIError('Lesson plan not found.', 404)

  const [version, planVersion] = await Promise.all([
    payload.findByID({
      collection: 'deck-versions',
      id: deckVersionId,
      depth: 0,
      overrideAccess: false,
      disableErrors: true,
      req,
    }),
    findReadableVersion(payload, { id: planVersionId, req, user }),
  ])
  if (!version || relId(version.deck) !== deck.id) {
    throw new APIError('Presentation not found.', 404)
  }
  if (!planVersion || relId(planVersion.lessonPlan) !== planId || deck.lessonNumber == null) {
    throw new APIError('This lesson is missing from that lesson plan version.', 404)
  }
  const shown = deckOnPlanVersion(deck, planVersion)
  if (!shown) throw new APIError('This lesson is missing from that lesson plan version.', 404)
  return { deck: shown, version, planVersion, planId }
}

export const downloadDeckEndpoint: Endpoint = {
  path: '/:id/download',
  method: 'get',
  handler: async (req) => {
    const { payload } = req
    const user = staffUser(req.user)
    if (!user) throw new APIError('Sign in to download presentations.', 401)
    const id = relId(req.routeParams?.id)
    if (!id) throw new APIError('Presentation not found.', 404)
    const kind = req.query?.as ?? 'pptx'
    if (kind !== 'pptx' && kind !== 'pdf' && kind !== 'aids') {
      throw new APIError('Choose PowerPoint, PDF or teacher aids.', 400)
    }
    const { deck, version, planVersion, planId } = await authorizeDeckRequest(req)

    let aids: ReturnType<typeof readDeckAids> | undefined
    if (kind === 'aids') {
      // The caller has passed the deck and plan version checks. The aids fields are system-only.
      const source = await payload.findByID({
        collection: 'deck-versions',
        id: version.id,
        depth: 0,
        select: { aids: true },
        overrideAccess: true,
        showHiddenFields: true,
        disableErrors: true,
        req,
      })
      aids = readDeckAids(source?.aids)
      if (!Array.isArray(aids.aids) || !aids.aids.length) {
        throw new APIError('This version has no teacher aids.', 404)
      }
    }

    const spec = await storedDeckSpec(req, version.id)
    if (!isObject(spec)) throw new APIError('Could not read this presentation.', 500)
    const artifacts = await deckDownloadArtifacts(req, {
      planId,
      planVersion,
      lessonNumber: deck.lessonNumber,
      versionId: version.id,
      createdAt: version.createdAt,
      spec,
      aids,
    })
    const key =
      kind === 'aids' ? artifacts.aidsKey! : kind === 'pdf' ? artifacts.pdfKey : artifacts.pptxKey
    const cached = await bestEffortArtifact(
      payload.logger,
      'read',
      () => getArtifact(key, kind === 'pptx'),
      null,
    )
    let bytes = cached
    if (!bytes) {
      const limited = await enforceUserRateLimit(req, 'export')
      if (limited) return limited
      try {
        bytes = await runWithConversionSlot(() => artifacts.render(planVersion, kind))
      } catch (err) {
        payload.logger.error(
          { err, deckId: id, versionId: version.id, kind },
          'Presentation download failed',
        )
        if (err instanceof PdfConversionError) {
          throw new APIError('Could not make a PDF of this presentation. Try again.', 502)
        }
        if (err instanceof DeckBuildError) {
          throw new APIError(
            "This presentation can't be made right now. Please tell your Subject administrator.",
            422,
          )
        }
        throw new APIError(
          aids ? 'Could not prepare the teacher aids.' : 'Could not prepare this presentation.',
          500,
        )
      }
    }
    if (!bytes) throw new APIError('Downloads are busy. Try again in a moment.', 503)

    const filename = deckDownloadFilename(planVersion, deck.lessonNumber, kind)
    // Usage counts (issue 877). Teacher aids are counted with the other lesson files.
    await countUsage(payload, user, kind === 'aids' ? 'download-other' : 'download-presentation', [
      { planId, lessonKey: lessonKeyAt(planVersion, deck.lessonNumber) },
    ])
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type': deckDownloadMime(kind),
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(bytes.length),
        'X-Artifact-Cache': cached ? 'HIT' : 'MISS',
      },
    })
  },
}
