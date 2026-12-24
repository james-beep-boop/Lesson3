/**
 * Places Quick Checks, answer keys and materials by the permanent ARES IDs inside them, and replaces
 * the older copy (issue 1215, SPEC §9). The file's name, its folder and the quiz list are not used.
 */
import { basename } from 'node:path'

import { documentIdHolders } from '../../decks/versionIdentity'
import { officialAttachmentLayout } from '../../hooks/derivedDocumentAttachment'
import { attachedLessonNumber } from '../../lib/derivedLessonEffects'
import { formatDay } from '../../lib/formatDate'
import { PRODUCT_NAME } from '../../lib/productName'
import { distinctIds, relId } from '../../lib/relId'
import { SUPPORTING_FILE_KINDS } from '../../lib/supportingFiles'
import { TECHNICAL_DETAILS } from '../../lib/technicalDetails'
import {
  documentConflicts,
  madeHere,
  storedDocumentKinds,
  storedKindOf,
  usedElsewhere,
  wrongPredecessor,
  type AresDocument,
} from '../documentIdentity'
import { IngestError } from '../errors'
import { writeSupportingFile } from '../importSupportingFiles'
import { sha256 } from '../lessonManifest'
import { documentKey } from '../schoolSetup/plan'
import { parseSupportingFileName } from '../supportingFileNames'
import { previousLessonNumber } from './deckMatching'
import {
  addRow,
  lessonLabel,
  resolvedPlan,
  trackPlan,
  type PlanDestination,
  type UploadContext,
  type UploadInput,
} from './types'

type Place = { plan: PlanDestination; lesson: number | null }
type IdentifiedFile = { file: UploadInput; identity: AresDocument }

const extensions = {
  'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
}

const kindNames: Record<string, string> = {
  LessonSequence: 'Lesson sequence',
  FinalExplanation: 'Final explanation',
  FinalExplanationTeacherKey: 'Final explanation teacher key',
  SummaryTable: 'Summary table',
  StudentSummaryTable: 'Student summary table',
  CompactTeacherGuide: 'Teacher guide',
  Presentation: 'Presentation',
  TeacherNotes: 'Teacher notes',
  ReferenceFigures: 'Reference figures',
  Handout: 'Handout',
  PracticalWorksheet: 'Practical worksheet',
  PrePostQuestionBooklet: 'Pre/post question booklet',
  PrePostAnswerSheet: 'Pre/post answer sheet',
  PrePostTeacherGuide: 'Pre/post teacher guide',
  PrePostCaptureSheet: 'Pre/post capture sheet',
  CFUSheet: 'Check for understanding sheet',
}

/** Why a file with good ARES details is not kept, or nothing when it is. */
export function notKept(identity: AresDocument) {
  if (madeHere(identity))
    return `${kindNames[identity.kind]}. ${PRODUCT_NAME} makes this document itself, so this copy is not kept.`
  if (!storedKindOf(identity))
    return `${kindNames[identity.kind]}. ${PRODUCT_NAME} does not keep this kind of document.`
  if (!identity.mimeType)
    return 'Quick Check, answer key or materials source file. Upload the Word or PDF copy instead.'
}

export const kindLabel = (kind: string) =>
  SUPPORTING_FILE_KINDS.find(({ value }) => value === kind)?.label ?? 'Supporting file'

/** The stored supporting documents the checked files are compared with, and where each one is. */
export async function storedDocuments(
  ctx: UploadContext,
  planIds: number[],
  documentIds: string[] = [],
) {
  const plans = distinctIds(planIds.filter((id) => id > 0))
  if (!plans.length && !documentIds.length) return { docs: [], at: () => false }
  const { docs } = await ctx.req.payload.find({
    collection: 'supporting-files',
    where: {
      or: [
        ...(plans.length ? [{ lessonPlan: { in: plans }, kind: { in: storedDocumentKinds } }] : []),
        ...(documentIds.length ? [{ documentId: { in: documentIds } }] : []),
      ],
    },
    select: {
      title: true,
      kind: true,
      mimeType: true,
      contentHash: true,
      documentId: true,
      aresReleaseDate: true,
      lessonPlan: true,
      lessonNumber: true,
      lessonKey: true,
    },
    sort: 'id',
    depth: 0,
    pagination: false,
    overrideAccess: true,
    req: ctx.req,
  })
  const layouts = new Map(
    await Promise.all(
      plans.map(async (id) => [id, await officialAttachmentLayout(ctx.req, id)] as const),
    ),
  )
  type Stored = (typeof docs)[number]
  /** Whether a stored document is for this plan and lesson, whatever number the lesson has now. */
  const at = (doc: Stored, { plan, lesson }: Place) => {
    if (relId(doc.lessonPlan) !== plan.id) return false
    if (lesson === null) return doc.lessonNumber == null && !doc.lessonKey
    const lessonId = plan.lessonIds?.[lesson - 1]
    if (lessonId && doc.lessonKey === `ares:${lessonId}`) return true
    const layout = layouts.get(plan.id)
    const number = layout ? attachedLessonNumber(doc, layout) : null
    return number !== null && number === previousLessonNumber({ plan, lesson }, layout!)
  }
  return { docs, at }
}

/** The plan and lesson with these IDs in the Official plans, counting plans in this upload. */
function placeOf(ctx: UploadContext, { unitId, lessonId }: AresDocument): Place | string {
  const plans = ctx.plans.filter((plan) => (plan.unitId ?? plan.boundUnitId) === unitId)
  if (plans.length > 1)
    return `Two lesson plans here claim this sub-strand. Ask a Site administrator. ${TECHNICAL_DETAILS} unit ID ${unitId}.`
  const [plan] = plans
  const lesson = lessonId ? (plan?.lessonIds?.indexOf(lessonId) ?? -1) : null
  if (plan && lesson !== -1)
    return { plan, lesson: lesson === null ? null : plan.lessons[lesson].number }
  if (lessonId && ctx.plans.some((other) => other.lessonIds?.includes(lessonId)))
    return `This file belongs to a different sub-strand from its lesson plan here. Ask whoever made the files. ${TECHNICAL_DETAILS} unit ID ${unitId}, lesson ID ${lessonId}.`
  return plan
    ? `Its lesson isn't in this app's lesson plan. Upload the newer lesson plan first. ${TECHNICAL_DETAILS} lesson ID ${lessonId}.`
    : `Its sub-strand isn't in this app yet. Upload its lesson plan first, or in the same upload. ${TECHNICAL_DETAILS} unit ID ${unitId}.`
}

const quoted = (docs: { title: string }[]) => {
  const titles = docs.map(({ title }) => `“${title}”`)
  return titles.length < 2
    ? titles.join('')
    : `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}`
}

/** The name it is stored and downloaded under, with the extension its contents need. */
function storedName(path: string, mimeType: keyof typeof extensions) {
  const name = basename(path)
  const extension = extensions[mimeType]
  return name.toLowerCase().endsWith(extension)
    ? name
    : `${name.replace(/\.(pdf|docx)$/i, '')}${extension}`
}

const hashOf = ({ document, bytes }: UploadInput) => document?.hash ?? sha256(bytes)

/**
 * Checks the files that have ARES IDs and can be kept. Returns where each one goes. `all` also has the
 * files of kinds that are not kept: their IDs count when the files of the upload are compared.
 */
export async function checkDocumentsById(
  ctx: UploadContext,
  files: IdentifiedFile[],
  all: IdentifiedFile[],
) {
  const placed: (Place & { kind: string; mimeType: string })[] = []
  const conflicts = documentConflicts(
    all.map(({ file, identity }) => ({ id: file.id, identity, hash: hashOf(file) })),
    ctx.claimedIds,
  )
  const kept = files.flatMap(({ file, identity }) => {
    const kind = storedKindOf(identity)
    const { mimeType } = identity
    if (!kind || !mimeType) return []
    const place = placeOf(ctx, identity)
    const conflict = file.documentConflict ?? conflicts.get(file.id)
    const label = kindLabel(kind)
    if (conflict || typeof place === 'string') {
      const where = typeof place === 'string' ? '' : ` for ${lessonLabel(place.plan, place.lesson)}`
      addRow(ctx, file, {
        status: 'check',
        sentence: `${label}${where}.`,
        detail: conflict ?? (place as string),
        display: { heldById: true },
      })
      return []
    }
    return [{ file, identity, hash: hashOf(file), kind, mimeType, label, ...place }]
  })
  const ids = kept.flatMap(({ identity: { documentId, replacesDocumentId } }) =>
    replacesDocumentId ? [documentId, replacesDocumentId] : [documentId],
  )
  const otherHolders = async (req: UploadContext['req'], used: string[]) =>
    new Set(
      (
        await documentIdHolders(
          req,
          used.map((id) => ({ id })),
        )
      ).flatMap((held) => (held.file == null ? [held.id] : [])),
    )
  const holders = await otherHolders(ctx.req, ids)
  const { docs, at } = await storedDocuments(
    ctx,
    kept.map(({ plan }) => plan.id),
    ids,
  )

  const queued = new Set<string>()
  const pending: ((typeof kept)[number] & { replaced: number[]; create: boolean })[] = []
  for (const item of kept) {
    const { file, identity, hash, kind, mimeType, label, plan, lesson } = item
    const { documentId, replacesDocumentId } = identity
    const sentence = `${label} for ${lessonLabel(plan, lesson)}.`
    const hold = (detail: string) =>
      addRow(ctx, file, { status: 'check', sentence, detail, display: { heldById: true } })
    const holder = [documentId, replacesDocumentId].find((id) => id && holders.has(id))
    const own = docs.filter((doc) => doc.documentId === documentId)
    const retired = docs.filter(
      (doc) => replacesDocumentId && doc.documentId === replacesDocumentId,
    )
    trackPlan(ctx, plan)
    if (holder || own.some((doc) => doc.kind !== kind || !at(doc, item))) {
      hold(usedElsewhere(holder ?? documentId))
      continue
    }
    if (retired.some((doc) => doc.kind !== kind || relId(doc.lessonPlan) !== plan.id)) {
      hold(wrongPredecessor(identity))
      continue
    }
    const here = docs.filter((doc) => doc.kind === kind && at(doc, item))
    // A document has one ID in all its formats, so another ID here is another document.
    const other = here.find(
      (doc) =>
        doc.documentId && doc.documentId !== documentId && doc.documentId !== replacesDocumentId,
    )
    if (other) {
      hold(
        `A different ARES document is already here: “${other.title}”. This file does not say that it replaces it. Ask whoever made the files. ${TECHNICAL_DETAILS} ${documentId}, ${other.documentId}.`,
      )
      continue
    }
    placed.push({ plan, lesson, kind, mimeType })
    const key = `${documentId} ${mimeType}`
    const copy = queued.has(key)
    queued.add(key)
    const same = own.find((doc) => doc.mimeType === mimeType)
    // A copy left without its lesson is not shown, so the same bytes still have to come in.
    const unchanged =
      same?.contentHash === `sha256:${hash}` && (lesson === null || same.lessonNumber != null)
    const replaced = [
      ...(same && !unchanged ? [same] : []),
      ...retired,
      // Only a copy with an ARES name of this kind: a file a person added is never touched.
      ...here.filter(
        (doc) =>
          !doc.documentId &&
          doc.mimeType === mimeType &&
          parseSupportingFileName(doc.title)?.kind === kind,
      ),
    ]
    ctx.setup?.matches(file.id, {
      kind: 'document',
      plan,
      lesson,
      name: documentKey(kind, mimeType),
      documentId,
      replacesDocumentId,
      moves: replaced.map(({ id }) => id),
    })
    ctx.signatures.push([
      plan.id,
      plan.official,
      plan.from,
      lesson,
      identity,
      replaced.map(({ id }) => id),
    ])
    const requires = plan.from ? [plan.from] : []
    const display = { placedBy: 'id' as const }
    if (copy || (unchanged && !replaced.length)) {
      addRow(ctx, file, {
        status: 'unchanged',
        sentence,
        detail: copy
          ? 'Same as another file in this upload.'
          : 'You already have this file. Nothing changes.',
        requires,
        display,
      })
      continue
    }
    pending.push({ ...item, replaced: replaced.map(({ id }) => id), create: !unchanged })
    if (!replaced.length) {
      addRow(ctx, file, {
        status: 'new',
        sentence,
        detail: own.length ? 'Kept beside its copy in the other format.' : undefined,
        requires,
        display,
      })
      continue
    }
    const date = file.release?.date
    const newest = replaced.reduce((day, doc) => {
      const stored = doc.aresReleaseDate ?? ''
      return stored > day ? stored : day
    }, '')
    const older = Boolean(date && newest > date)
    // Only the upload page lets the reader tick one file.
    const keeps = ctx.setup || ctx.folder ? 'The copy here stays.' : ''
    const replaces = `Replaces ${quoted(replaced)}, which ${replaced.length === 1 ? 'moves' : 'move'} to Recently deleted.`
    addRow(ctx, file, {
      status: 'replace',
      sentence,
      detail: older
        ? `This file is from an older ARES release (${formatDay(date!)}) than the copy here (${formatDay(newest)}). ${keeps || `The copy here stays unless you choose to replace it. ${replaces}`}`
        : replaces,
      requires,
      display: {
        ...display,
        moves: replaced.map(({ title }) => title),
        ...(older ? { olderRelease: true } : {}),
      },
      ...(older ? { individual: true } : {}),
    })
  }

  ctx.write.push(async (tx, selected) => {
    const writing = pending.filter(({ file }) => selected.has(file.id))
    if (!writing.length) return
    // The upload was checked under the lock, but a lesson plan or presentation written earlier in
    // this transaction may have taken an ID.
    const [taken] = await otherHolders(
      tx.req,
      writing.map(({ identity }) => identity.documentId),
    )
    if (taken) throw new IngestError(usedElsewhere(taken))
    // The older copies go first: the database allows one file for each document ID and type. A Word
    // file and its PDF can both name the same older copies.
    const replaced = distinctIds(writing.flatMap((item) => item.replaced))
    if (replaced.length) {
      const { errors } = await tx.req.payload.delete({
        collection: 'supporting-files',
        where: { id: { in: replaced } },
        depth: 0,
        overrideAccess: true,
        req: tx.req,
      })
      if (errors.length)
        throw new IngestError(
          'An older copy could not be moved to Recently deleted. Nothing was changed.',
        )
    }
    for (const { file, identity, hash, kind, mimeType, plan, lesson, create } of writing) {
      if (!create) continue
      await writeSupportingFile(
        tx.req,
        { lessonPlan: resolvedPlan(tx, plan).plan, lessonNumber: lesson, kind },
        {
          name: { name: storedName(file.path, mimeType), mimeType },
          ...(file.document ?? { bytes: file.bytes, hash }),
        },
        tx.written,
        { aresReleaseDate: file.release?.date, setupFileDate: file.setupFileDate },
        identity.documentId,
      )
    }
  })
  return placed
}
