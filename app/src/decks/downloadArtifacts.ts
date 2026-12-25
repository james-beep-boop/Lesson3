import { createHash } from 'node:crypto'
import type { PayloadRequest } from 'payload'

import { artifactKey } from '../generator/artifactCache'
import { PPTX_MIME } from '../generator/docxToPdf'
import { mimeFor, safePrefix } from '../generator/exportArtifacts'
import { canonicalJson } from '../lib/canonicalJson'
import type { DocumentSnapshot } from '../lib/derivedLessonEffects'
import type { LessonBundleVersion } from '../payload-types'
import { buildAidsZip } from './buildAids'
import { buildReferenceFiguresPdf, selectReferenceFigureSlides } from './referenceFigures'
import { deckArtifactKeys, deckBuildData, deckRenderer, findDeckPictures } from './renderVersion'

export type DeckDownloadKind = 'pptx' | 'pdf' | 'aids'
type Aids = Record<string, unknown>

export async function deckDownloadArtifacts(
  req: PayloadRequest,
  inputs: {
    planId: number
    planVersion: DocumentSnapshot & { id: number }
    lessonNumber: number
    versionId: number
    createdAt: string
    spec: Record<string, unknown>
    aids?: Aids
  },
) {
  const { planId, planVersion, lessonNumber, versionId, spec, aids } = inputs
  const referenceFigures = aids && selectReferenceFigureSlides(spec)
  const pictures = await findDeckPictures(req, planId, lessonNumber, spec, planVersion)
  const scopeInputs = {
    versionId,
    planVersionId: planVersion.id,
    lessonNumber,
    documents: spec.documents,
  }
  const keys = deckArtifactKeys({ ...scopeInputs, pictures })
  const aidsScope =
    referenceFigures && referenceFigures.positions.length
      ? keys.slidesScope
      : deckArtifactKeys({ ...scopeInputs, pictures: [] }).slidesScope
  const aidsKey = aids
    ? artifactKey({
        scope: `${aidsScope}:aids:${createHash('sha256').update(canonicalJson(aids)).digest('hex')}`,
        kind: 'zip',
        doc: 'teacher-aids-v2',
      })
    : null

  const renderer = (fullPlan: LessonBundleVersion) =>
    deckRenderer(req, { ...inputs, planVersion: fullPlan, pictures })

  async function render(fullPlan: LessonBundleVersion, kind: DeckDownloadKind): Promise<Buffer> {
    const { file, timestamp, writeCache } = renderer(fullPlan)
    if (kind !== 'aids') return file(kind)
    if (!aids || !aidsKey) throw new Error('This version has no teacher aids.')

    let referenceFiguresPdf: Buffer | null = null
    let referenceFiguresFailed = false
    if (referenceFigures && referenceFigures.positions.length) {
      try {
        referenceFiguresPdf = await buildReferenceFiguresPdf(await file('pdf'), referenceFigures)
      } catch (err) {
        referenceFiguresFailed = true
        req.payload.logger.error(
          { err, planId, versionId },
          'Could not make ReferenceFigures.pdf for presentation version',
        )
      }
    }
    const zip = await buildAidsZip(
      spec,
      deckBuildData(fullPlan),
      lessonNumber,
      aids,
      timestamp,
      referenceFiguresPdf,
    )
    if (!referenceFiguresFailed) await writeCache(aidsKey, zip)
    return zip
  }

  return { ...keys, aidsKey, render }
}

export const deckDownloadMime = (kind: DeckDownloadKind) =>
  kind === 'aids' ? 'application/zip' : kind === 'pptx' ? PPTX_MIME : mimeFor(kind)

export function deckDownloadFilename(
  planVersion: Pick<LessonBundleVersion, 'meta'>,
  lessonNumber: number,
  kind: DeckDownloadKind,
) {
  const prefix = safePrefix(planVersion.meta?.filePrefix)
  return `${prefix}_L${lessonNumber}_${kind === 'aids' ? 'TeacherAids.zip' : `Slides.${kind}`}`
}
