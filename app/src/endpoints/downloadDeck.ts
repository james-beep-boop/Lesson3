import { createHash } from 'node:crypto'
import { APIError, type Endpoint } from 'payload'
import sharp from 'sharp'

import { buildDeck } from '../decks'
import { findDeckArt, readDeckArt } from '../decks/art'
import { buildAidsZip } from '../decks/buildAids'
import { buildReferenceFiguresPdf, selectReferenceFigureSlides } from '../decks/referenceFigures'
import { DECK_RENDER_VERSION } from '../decks/renderVersion'
import { deckArtIds } from '../decks/spec'
import { readDeckAids, readDeckSpec } from '../decks/storage'
import { bundleToAresData } from '../generator/adapter'
import {
  artifactKey,
  bestEffortArtifact,
  getArtifact,
  putArtifact,
} from '../generator/artifactCache'
import { PdfConversionError, PPTX_MIME, pptxToPdf } from '../generator/docxToPdf'
import { mimeFor, safePrefix } from '../generator/exportArtifacts'
import { isObject } from '../ingest/resourceLinks'
import { canonicalJson } from '../lib/canonicalJson'
import { runWithConversionSlot } from '../lib/conversionLimit'
import { enforceUserRateLimit } from '../lib/rateLimit'
import { findReadablePlan, findReadableVersion } from '../lib/readBundle'
import { relId } from '../lib/relId'

export const downloadDeckEndpoint: Endpoint = {
  path: '/:id/download',
  method: 'get',
  handler: async (req) => {
    const { payload, user } = req
    if (!user) throw new APIError('Sign in to download presentations.', 401)
    const id = relId(req.routeParams?.id)
    if (!id) throw new APIError('Presentation not found.', 404)
    const kind = req.query?.as ?? 'pptx'
    const requestedVersion = relId(req.query?.planVersion)
    const requestedDeckVersion = relId(req.query?.deckVersion)
    if (kind !== 'pptx' && kind !== 'pdf' && kind !== 'aids') {
      throw new APIError('Choose PowerPoint, PDF or teacher aids.', 400)
    }
    if (req.query?.planVersion !== undefined && !requestedVersion) {
      throw new APIError('Choose a lesson plan version.', 400)
    }

    if (req.query?.deckVersion !== undefined && !requestedDeckVersion) {
      throw new APIError('Choose a presentation version.', 400)
    }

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
    if (
      !planVersion ||
      relId(planVersion.lessonPlan) !== planId ||
      planVersion.meta?.substrand_id?.trim() !== deck.substrandId ||
      !planVersion.lessons?.some(({ number }) => number === deck.lessonNumber)
    ) {
      throw new APIError('This lesson is missing from that lesson plan version.', 404)
    }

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

    const spec = readDeckSpec(version.spec)
    if (!isObject(spec)) throw new APIError('Could not read this presentation.', 500)
    const referenceFigures = aids ? selectReferenceFigureSlides(spec) : undefined
    const pictures =
      aids && !referenceFigures?.positions.length
        ? []
        : await Promise.all(
            [...deckArtIds(spec)].filter(Boolean).map(async (artId) => ({
              artId,
              file: await findDeckArt(req, planId, deck.lessonNumber, artId),
            })),
          )
    // The plan supplies lesson resources and unit context. Pictures can be updated separately
    // from the deck. Both are render inputs and must invalidate cached output when they change.
    const scope = `deck-render:${DECK_RENDER_VERSION}:deck-version:${version.id}:plan-version:${planVersionId}`
    const slidesScope = `${scope}:art:${pictures.map(({ file }) => file?.id ?? 0).join(',')}`
    const pptxKey = artifactKey({ scope: slidesScope, kind: 'pptx', doc: 'slides' })
    const pdfKey = artifactKey({ scope: slidesScope, kind: 'pdf', doc: 'slides' })
    const key = aids
      ? artifactKey({
          scope: `${slidesScope}:aids:${createHash('sha256').update(canonicalJson(aids)).digest('hex')}`,
          kind: 'zip',
          doc: 'teacher-aids-v2',
        })
      : kind === 'pdf'
        ? pdfKey
        : pptxKey
    // A rebuild of the same version gives the same bytes: the files carry the version's own date.
    const timestamp = new Date(version.createdAt)
    const readCache = (key: string) =>
      bestEffortArtifact(payload.logger, 'read', () => getArtifact(key), null)
    const writeCache = (key: string, bytes: Buffer) =>
      bestEffortArtifact(payload.logger, 'write', () => putArtifact(key, bytes), undefined)
    const renderPptx = async () => {
      const art = new Map<string, Buffer>()
      for (const { artId, file } of pictures) {
        if (!file) continue
        const picture = file.filename ? await readDeckArt(req, file.filename) : null
        if (!picture) throw new Error(`Presentation picture ${file.id} is missing from storage`)
        art.set(
          artId,
          file.mimeType === 'image/png' ? picture : await sharp(picture).png().toBuffer(),
        )
      }
      const pptx = await buildDeck(
        spec,
        bundleToAresData(planVersion),
        deck.lessonNumber,
        timestamp,
        art,
      )
      await writeCache(pptxKey, pptx)
      return pptx
    }
    const renderPdf = async () => {
      const pptx = (await readCache(pptxKey)) ?? (await renderPptx())
      const pdf = await pptxToPdf(pptx)
      await writeCache(pdfKey, pdf)
      return pdf
    }

    const cached = await readCache(key)
    let bytes = cached
    if (!bytes) {
      const limited = await enforceUserRateLimit(req, 'export')
      if (limited) return limited
      try {
        bytes = await runWithConversionSlot(async () => {
          if (aids) {
            let referenceFiguresPdf: Buffer | null = null
            let referenceFiguresFailed = false
            if (referenceFigures?.positions.length) {
              try {
                const pdf = (await readCache(pdfKey)) ?? (await renderPdf())
                referenceFiguresPdf = await buildReferenceFiguresPdf(pdf, referenceFigures)
              } catch (err) {
                referenceFiguresFailed = true
                payload.logger.error(
                  { err, deckId: id, versionId: version.id },
                  'Could not make ReferenceFigures.pdf for presentation version',
                )
              }
            }
            const zip = await buildAidsZip(
              spec,
              bundleToAresData(planVersion),
              deck.lessonNumber,
              aids,
              timestamp,
              referenceFiguresPdf,
            )
            if (!referenceFiguresFailed) await writeCache(key, zip)
            return zip
          }
          return kind === 'pptx' ? renderPptx() : renderPdf()
        })
      } catch (err) {
        payload.logger.error(
          { err, deckId: id, versionId: version.id, kind },
          'Presentation download failed',
        )
        if (err instanceof PdfConversionError) {
          throw new APIError('Could not make a PDF of this presentation. Try again.', 502)
        }
        throw new APIError(
          aids ? 'Could not prepare the teacher aids.' : 'Could not prepare this presentation.',
          500,
        )
      }
    }
    if (!bytes) throw new APIError('Downloads are busy. Try again in a moment.', 503)

    const prefix = safePrefix(planVersion.meta?.filePrefix)
    const filename = `${prefix}_L${deck.lessonNumber}_${kind === 'aids' ? 'TeacherAids.zip' : `Slides.${kind}`}`
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type':
          kind === 'aids' ? 'application/zip' : kind === 'pptx' ? PPTX_MIME : mimeFor(kind),
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(bytes.length),
        'X-Artifact-Cache': cached ? 'HIT' : 'MISS',
      },
    })
  },
}
