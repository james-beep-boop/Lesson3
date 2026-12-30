import type { PayloadRequest } from 'payload'
import sharp from 'sharp'

import { buildDeckWithChecks, buildDeckWithReport, DeckBuildError, type DeckCheckPosition } from '.'
import { findDeckArt, readDeckArt, type DeckArtKey } from './art'
import { deckArtIds, missingDocumentIds, withoutDocumentIds } from './spec'
import { readDeckAidsFile, readDeckSpec } from './storage'
import type { AresDataObject } from '../generator'
import { bundleToAresData } from '../generator/adapter'
import {
  artifactKey,
  bestEffortArtifact,
  deleteArtifact,
  getArtifact,
  getArtifactMetadata,
  hasArtifact,
  putArtifact,
} from '../generator/artifactCache'
import { decodeCachedJson } from '../generator/cacheCodecs'
import { pptxToPdf } from '../generator/docxToPdf'
import { CREDITS_MODE_STEP } from '../generator/renderVersion'
import { canonicalJson } from '../lib/canonicalJson'
import { lessonKeysAt, type DocumentSnapshot } from '../lib/derivedLessonEffects'
import { isObject } from '../ingest/resourceLinks'
import type { DeckVersion, LessonBundleVersion } from '../payload-types'

/** Increment when existing deck cache entries need to be rebuilt. */
// 5: the deck and aids files carry the version's creation date, not the build time.
// 6: ARES presentations @ 01f16241 (issue 712): two-part CFU slides, and the builder's own fixed
// date 2026-01-01 and `unitId lessonId` Keywords in place of the version's creation date.
// 7: the presentation PDF leaves out hidden teacher slides (issue 719).
// 8: ARES presentations @ e97ea246 (issue 749): new figure drawing (Venn, tree, histogram, grid lines,
// labels clear of strokes), text block layouts and the 16-lesson unit map.
// 9: use the original JPEG bytes and a .jpg media extension for supplied JPEG pictures (issue 750).
// 10: ARES presentations @ f0556b30 add a goals caption and columns for long unit maps (issue 783).
// 11: ARES presentations @ 010ac349 omit the unit map's 'So far:' line when it has no text (issue 789).
// 12: Mark's final credits text and links (issue 821). Every cached presentation must rebuild once.
// 13: ARES presentations @ 00a97790 (issue 844): black-and-white figures for Essential and Core
// Mathematics too, not only Mathematics. Every cached presentation must rebuild once.
// 14: ARES presentations @ 93656718 (issue 870): 120-minute Specimen Collection lessons, a hidden
// teacher-only Summary Table slide when the spec asks for one, and renumbered quiz registry paths.
// 15: store check-for-understanding positions atomically with the PowerPoint cache entry.
// 16: ARES figures @ dfb6a1fd fit periodic symbols and colour keys and repair 16 figure faults.
// 17: ARES presentations @ dfb6a1fd: one linked credits line on every slide and teacher aid page, its
// text chosen by the credits file's mode (issue 1165).
// 18: ARES presentations @ 8b31a5f80: the document IDs in the PowerPoint file, the teacher notes and
// each handout (issue 1212).
// 19: ARES presentations @ 59481c4a draw no-art titles, materials cues, vectors and approved figures.
// 20: Mark's 24 December credits on every slide and teacher aid page, and raised and lowered
// characters printed as such in the teacher aids (issue 1284).
// 21: ARES @ 77dd3241 puts credits on two slides and Lesson3 keeps the Word builder's handout bytes.
// 22: ARES @ 6ac1e812 prints ARES links in the agreed form (http://ares.local/go/?k=...) and corrects
// the labels of two drawings (issue 1308).
// 23: ARES @ 59c66f87 draws Mark's final ARES Education and SeaVuria logos (30 December 2026).
export const DECK_RENDER_VERSION = 23 + CREDITS_MODE_STEP

/**
 * The builder's lesson data for a plan version: the generator's data object with the plan's unit ID
 * put back, since build_deck.js checks it (issue 712). `bundleToAresData` leaves it out for the Word
 * documents of a plan without document IDs.
 */
export function deckBuildData(planVersion: LessonBundleVersion): AresDataObject {
  const data = bundleToAresData(planVersion)
  const unitId = planVersion.meta?.unitId
  return { ...data, META: { ...(data.META as object), ...(unitId ? { unitId } : {}) } }
}

export type DeckPicture = { artId: string; file: Awaited<ReturnType<typeof findDeckArt>> }

/** The picture lookups in cache-key order. */
export function deckPictureKeys(
  planId: number,
  lessonNumber: number,
  spec: Record<string, unknown>,
  planVersion: DocumentSnapshot,
): DeckArtKey[] {
  const index = planVersion.lessons?.findIndex((lesson) => lesson.number === lessonNumber) ?? -1
  const lessonKeys = lessonKeysAt(planVersion, index)
  return [...deckArtIds(spec)]
    .filter(Boolean)
    .map((artId) => ({ lessonPlan: planId, lessonNumber, artId, lessonKeys }))
}

/** The stored picture for each art id the spec names, for the deck's lesson. */
export function findDeckPictures(
  req: PayloadRequest,
  planId: number,
  lessonNumber: number,
  spec: Record<string, unknown>,
  planVersion: DocumentSnapshot,
): Promise<DeckPicture[]> {
  return Promise.all(
    deckPictureKeys(planId, lessonNumber, spec, planVersion).map(async ({ artId, lessonKeys }) => ({
      artId,
      file: await findDeckArt(req, planId, lessonNumber, artId, lessonKeys),
    })),
  )
}

/**
 * The builder's picture bytes for each stored picture: original PNG or JPEG, or WebP converted to PNG. A record
 * whose file is missing throws a {@link DeckBuildError} naming the picture, unless
 * `leaveOutMissing`: then that picture is left out (and logged), so the builder reports it as missing
 * like a picture that was never uploaded (issue 656).
 */
export async function loadDeckArt(
  req: PayloadRequest,
  pictures: DeckPicture[],
  { leaveOutMissing = false }: { leaveOutMissing?: boolean } = {},
): Promise<Map<string, Buffer>> {
  const art = new Map<string, Buffer>()
  for (const { artId, file } of pictures) {
    if (!file) continue
    const picture = file.filename ? await readDeckArt(req, file.filename) : null
    if (!picture) {
      const message = `Presentation picture ${file.id} is missing from storage`
      req.payload.logger.warn({ artId, fileId: file.id }, message)
      if (!leaveOutMissing) {
        // A download refuses in the words the builder's own missing picture gets (issue 712).
        throw new DeckBuildError([
          `The picture “${artId}” is missing. Ask an administrator to upload the files again.`,
        ])
      }
      continue
    }
    const pptxReady = file.mimeType === 'image/png' || file.mimeType === 'image/jpeg'
    art.set(artId, pptxReady ? picture : await sharp(picture).png().toBuffer())
  }
  return art
}

/**
 * Build a deck spec that is not stored (the editor's unsaved words, issue 656) from the same inputs
 * as a download of the deck: the lesson plan version and the deck's pictures. Returns the builder's
 * report with the file. Nothing is cached, since the spec may never be saved. The caller has checked
 * that the caller may read the deck and plan versions. Nobody keeps this file, so it gets no document
 * IDs: a stored version whose IDs are incomplete can then still be shown and saved (issue 1212).
 */
export async function buildDeckFromSpec(
  req: PayloadRequest,
  {
    planId,
    lessonNumber,
    planVersion,
    spec,
  }: {
    planId: number
    lessonNumber: number
    planVersion: LessonBundleVersion
    spec: Record<string, unknown>
  },
) {
  const pictures = await findDeckPictures(req, planId, lessonNumber, spec, planVersion)
  return buildDeckWithReport(
    withoutDocumentIds(spec),
    deckBuildData(planVersion),
    lessonNumber,
    // A missing picture file is one of the builder's errors here, so the editor still sees the slide
    // and a save can tell that the version already had it.
    await loadDeckArt(req, pictures, { leaveOutMissing: true }),
  )
}

export function deckArtifactKeys({
  versionId,
  planVersionId,
  lessonNumber,
  pictures,
  documents,
}: {
  versionId: number
  planVersionId: number
  lessonNumber: number
  pictures: { file: { id: number } | null }[]
  /** The spec's document IDs. */
  documents?: unknown
}) {
  // The plan supplies lesson resources and unit context. Pictures can be updated separately
  // from the deck. Both are render inputs and must invalidate cached output when they change.
  // An upload can add document IDs to a saved version (issue 1201), so files made without them are
  // never served for it afterwards. A version without IDs keeps its key.
  const scope =
    `deck-render:${DECK_RENDER_VERSION}:deck-version:${versionId}:plan-version:${planVersionId}:lesson:${lessonNumber}` +
    (documents ? `:documents:${canonicalJson(documents)}` : '')
  const slidesScope = `${scope}:art:${pictures.map(({ file }) => file?.id ?? 0).join(',')}`
  const pptxKey = artifactKey({ scope: slidesScope, kind: 'pptx', doc: 'slides' })
  const pdfKey = artifactKey({ scope: slidesScope, kind: 'pdf', doc: 'slides' })
  return { slidesScope, pptxKey, pdfKey }
}

/** A prepared presentation's checks, or null until both files are in the cache. */
export async function preparedDeckChecks(
  req: PayloadRequest,
  { pptxKey, pdfKey }: { pptxKey: string; pdfKey: string },
): Promise<DeckCheckPosition[] | null> {
  if (!(await hasArtifact(pdfKey))) return null
  return bestEffortArtifact(
    req.payload.logger,
    'read',
    async () => {
      const bytes = await getArtifactMetadata(pptxKey)
      if (!bytes) return null
      const checks = decodeCachedJson(
        bytes,
        (value): value is DeckCheckPosition[] =>
          Array.isArray(value) &&
          value.every(
            (row: unknown) =>
              isObject(row) &&
              typeof row.cfuId === 'string' &&
              Number.isSafeInteger(row.slide) &&
              Number.isSafeInteger(row.pdfPage),
          ),
      )
      if (!checks) throw new Error('Invalid cached check-for-understanding positions.')
      return checks
    },
    null,
  )
}

// Downloads and prewarm can ask for the same file while a render is running.
// Next can load a separate server chunk for the jobs runner.
const renderingKey = Symbol.for('lesson3.deckRenders')
const globals = globalThis as unknown as Record<symbol, Map<string, Promise<Buffer>> | undefined>
const rendering = (globals[renderingKey] ??= new Map())
async function renderOnce(key: string, render: () => Promise<Buffer>): Promise<Buffer> {
  const running = rendering.get(key)
  if (running) return running
  const work = render()
  rendering.set(key, work)
  try {
    return await work
  } finally {
    rendering.delete(key)
  }
}

/**
 * The one render path for a deck version's slides, shared by the single download, the
 * all-presentations ZIP and the background prewarm job. It reads and writes the artifact cache;
 * the caller has already checked that the caller may read the deck and plan versions.
 */
export function deckRenderer(
  req: PayloadRequest,
  {
    versionId,
    createdAt,
    planVersion,
    lessonNumber,
    spec,
    pictures,
  }: {
    versionId: number
    createdAt: string
    planVersion: LessonBundleVersion
    lessonNumber: number
    spec: Record<string, unknown>
    pictures: DeckPicture[]
  },
) {
  const { payload } = req
  const keyInputs = { versionId, planVersionId: planVersion.id, lessonNumber, pictures }
  const { slidesScope, pptxKey, pdfKey } = deckArtifactKeys({
    ...keyInputs,
    documents: spec.documents,
  })
  // A rebuild of the same version gives the same bytes: the builder stamps the slides with its own
  // fixed date, and the teacher aids ZIP carries the version's own date.
  const timestamp = new Date(createdAt)
  const readCache = (key: string) =>
    bestEffortArtifact(payload.logger, 'read', () => getArtifact(key, key === pptxKey), null)
  const writeCache = (key: string, bytes: Buffer, metadata?: Buffer) =>
    bestEffortArtifact(payload.logger, 'write', () => putArtifact(key, bytes, metadata), undefined)
  const renderPptx = async () => {
    const art = await loadDeckArt(req, pictures)
    const { pptx, checks } = await buildDeckWithChecks(
      spec,
      deckBuildData(planVersion),
      lessonNumber,
      art,
    )
    await writeCache(pptxKey, pptx, Buffer.from(JSON.stringify(checks)))
    return pptx
  }
  const renderPdf = async () => {
    const pptx = await file('pptx')
    const pdf = await pptxToPdf(pptx)
    await writeCache(pdfKey, pdf)
    return pdf
  }
  /** The cached file, or a fresh render that is then cached. */
  const file = async (kind: 'pptx' | 'pdf') =>
    (await readCache(kind === 'pdf' ? pdfKey : pptxKey)) ??
    renderOnce(kind === 'pdf' ? pdfKey : pptxKey, kind === 'pdf' ? renderPdf : renderPptx)
  /** Drop the files made before an upload gave this version its document IDs: nothing reads them. */
  const dropFilesWithoutIds = async () => {
    if (!spec.documents) return
    const old = deckArtifactKeys(keyInputs)
    await Promise.all([deleteArtifact(old.pptxKey), deleteArtifact(old.pdfKey)])
  }
  return { slidesScope, pptxKey, pdfKey, timestamp, writeCache, file, dropFilesWithoutIds }
}

/** What {@link deckBuildInputs} reads. All of it needs `showHiddenFields`. */
export const deckInputFields = {
  spec: true,
  aids: true,
  aidsUnitId: true,
  aidsLessonId: true,
  aidsNoAidReason: true,
  aidsLayout: true,
} as const

/**
 * A stored version's spec and teacher aids as the builders take them. A version without handouts has an
 * empty `aids` list: its teacher notes come from the spec alone (issue 1315). The builders stop when
 * only some of a presentation's documents have an ID. Uploads refuse that now, but a version stored
 * before may have it: all its files are then made without document IDs, and cached as such (issue 1212).
 */
export function deckBuildInputs(
  req: Pick<PayloadRequest, 'payload'>,
  version: Pick<DeckVersion, 'id' | keyof typeof deckInputFields>,
): { spec: Record<string, unknown>; aids: Record<string, unknown> } {
  const spec = readDeckSpec(version.spec)
  if (!isObject(spec)) throw new Error(`Presentation version ${version.id} could not be read`)
  const aids = readDeckAidsFile(version)
  const missing = missingDocumentIds(spec, aids)
  if (!missing.length) return { spec, aids }
  req.payload.logger.warn(
    { versionId: version.id, missing },
    'Presentation files are made without document IDs: some of the IDs are missing',
  )
  return { spec: withoutDocumentIds(spec), aids: withoutDocumentIds(aids) }
}

/**
 * A deck version's stored spec and teacher aids, read back for the builders, hidden fields included: a
 * check for understanding's question and options, the aids and the IDs are system fields no reader is
 * shown (issue 712). Call only after the caller's read checks.
 */
export async function storedDeckInputs(req: PayloadRequest, versionId: number) {
  const stored = await req.payload.findByID({
    collection: 'deck-versions',
    id: versionId,
    depth: 0,
    select: deckInputFields,
    overrideAccess: true,
    showHiddenFields: true,
    req,
  })
  return deckBuildInputs(req, stored)
}

/** A renderer for a stored deck version, with its pictures looked up. Same checks as above. */
export async function deckVersionRenderer(
  req: PayloadRequest,
  {
    planId,
    lessonNumber,
    version,
    planVersion,
  }: {
    planId: number
    lessonNumber: number
    version: Pick<DeckVersion, 'id' | 'createdAt'>
    planVersion: LessonBundleVersion
  },
) {
  const { spec } = await storedDeckInputs(req, version.id)
  return deckRenderer(req, {
    versionId: version.id,
    createdAt: version.createdAt,
    planVersion,
    lessonNumber,
    spec,
    pictures: await findDeckPictures(req, planId, lessonNumber, spec, planVersion),
  })
}
