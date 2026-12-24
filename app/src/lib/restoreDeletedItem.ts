import { sql } from '@payloadcms/db-postgres'
import { APIError, ValidationError, type PayloadRequest } from 'payload'

import { deckDocumentIds } from '../decks/spec'
import { documentIdHolders, otherHolder } from '../decks/versionIdentity'
import { refreshCaller } from '../endpoints/respond'
import { parseSupportingFileName } from '../ingest/supportingFileNames'
import { officialAttachmentLayout } from '../hooks/derivedDocumentAttachment'
import {
  aresUnitInUse,
  canRestoreDeleted,
  canUseRecentlyDeleted,
  checkHeldBytes,
  deletedItemsCutoff,
  deletedKinds,
  heldReplaced,
  storedDocs,
  type DeletedDoc,
  type DeletedEntry,
  type DeletedSnapshot,
} from './deletedItems'
import { attachedLessonNumber, attachmentSubstrandMatches } from './derivedLessonEffects'
import { relId } from './relId'
import { lockRows, rowsOf, sqlIdList, takeAdvisoryLock, txDb } from './txDb'

type Held = DeletedEntry & { snapshot: DeletedSnapshot }
const missing = () => new APIError('This deleted item is no longer available.', 404)
const conflict = (message: string) => new APIError(message, 409)

async function checkPlanIdentity(
  req: PayloadRequest,
  planId: number,
  grade: number,
  unitId: unknown,
  versions: DeletedDoc[] = [],
) {
  const db = await txDb(req)
  if (typeof unitId === 'string') {
    const occupied = rowsOf(
      await db.execute(sql`
      SELECT id FROM lesson_plans WHERE id <> ${planId} AND ares_unit_id = ${unitId}
    `),
    )
    if (occupied.length) throw conflict(aresUnitInUse)
  }
  const substrands = new Set(
    versions
      .map((version) => (version.meta as { substrand_id?: string } | null)?.substrand_id?.trim())
      .filter(Boolean),
  )
  for (const substrand of substrands) {
    // Older uploads match by sub-strand within a grade. Two units with different permanent IDs
    // can use the same short sub-strand code.
    const occupied = rowsOf(
      await db.execute(sql`
      SELECT 1 FROM lesson_bundle_versions v JOIN lesson_plans p ON p.id = v.lesson_plan_id
      WHERE p.id <> ${planId} AND p.subject_grade_id = ${grade}
        AND btrim(v.meta_substrand_id) = ${substrand}
        AND (${unitId == null} OR p.ares_unit_id IS NULL)
      LIMIT 1
    `),
    )
    if (occupied.length) throw conflict('Another lesson plan already uses this sub-strand.')
  }
}

async function checkDestination(req: PayloadRequest, row: Held) {
  const { snapshot, kind } = row
  const root = snapshot[kind]?.[0]
  if (!root) throw new Error('The deleted item has no snapshot.')
  const grade = await req.payload.db.findOne({
    collection: 'subject-grades',
    where: { id: { equals: row.subject_grade } },
    req,
  })
  if (!grade) throw conflict('The subject and grade for this item are gone.')

  const planId = relId(root.lessonPlan)
  if (kind !== 'lesson-plans' && planId !== null) {
    await lockRows(req, 'lesson_plans', [planId])
    const [plan] = await storedDocs(req, 'lesson-plans', { id: { equals: planId } })
    if (!plan) throw conflict('Restore the lesson plan first.')
    if (kind === 'lesson-bundle-versions') {
      const meta = root.meta as { unitId?: string } | null
      // The existing plan already occupies its sub-strand. Restoring one of its versions does
      // not create another plan, but its permanent ARES unit must still be available.
      await checkPlanIdentity(req, planId, row.subject_grade, plan.aresUnitId ?? meta?.unitId)
    }
    if (
      (kind === 'supporting-files' || kind === 'decks') &&
      typeof root.lessonNumber === 'number' &&
      snapshot.attachment?.officialVersion !== relId(plan.officialVersion)
    ) {
      // A number can now belong to a different lesson. Follow the saved key, or park the
      // attachment so an administrator can reattach it. Whole plans restore their own layout.
      const layout = await officialAttachmentLayout(req, planId)
      const lessonKey =
        snapshot.attachment?.lessonKey ||
        (typeof root.lessonKey === 'string' && root.lessonKey) ||
        `missing:${root.id}`
      const attachment = { lessonKey, lessonNumber: root.lessonNumber }
      const { substrandId } = root
      root.lessonNumber =
        layout &&
        (kind !== 'decks' ||
          (typeof substrandId === 'string' &&
            attachmentSubstrandMatches({ ...attachment, substrandId }, layout)))
          ? attachedLessonNumber(attachment, layout)
          : null
      root.lessonKey = lessonKey
    }
  }
  if (kind === 'deck-versions') {
    const deckId = relId(root.deck)!
    await lockRows(req, 'decks', [deckId])
    const [deck] = await storedDocs(req, 'decks', { id: { equals: deckId } })
    if (!deck) throw conflict('Restore the presentation first.')
  }
  if (kind === 'lesson-plans') {
    await checkPlanIdentity(
      req,
      root.id,
      row.subject_grade,
      root.aresUnitId,
      snapshot['lesson-bundle-versions'] ?? [],
    )
  }
  for (const deck of snapshot.decks ?? []) {
    if (deck.lessonNumber == null) continue
    const occupied = await storedDocs(req, 'decks', {
      or: [
        {
          subjectGrade: { equals: deck.subjectGrade },
          substrandId: { equals: deck.substrandId },
          lessonNumber: { equals: deck.lessonNumber },
        },
        ...(deck.lessonKey
          ? [
              {
                lessonPlan: { equals: deck.lessonPlan },
                lessonKey: { equals: deck.lessonKey },
                lessonNumber: { exists: true },
              },
            ]
          : []),
      ],
    })
    if (occupied.length) throw conflict('This lesson already has a presentation.')
  }
  for (const file of snapshot['supporting-files'] ?? []) {
    if (file.kind !== 'deck-art' || file.lessonNumber == null) continue
    const occupied = await storedDocs(req, 'supporting-files', {
      lessonPlan: { equals: file.lessonPlan },
      kind: { equals: 'deck-art' },
      title: { equals: file.title },
      or: [
        { lessonNumber: { equals: file.lessonNumber } },
        ...(file.lessonKey
          ? [{ lessonKey: { equals: file.lessonKey }, lessonNumber: { exists: true } }]
          : []),
      ],
    })
    if (occupied.length)
      throw conflict('This lesson already has a copy of that presentation picture.')
  }
  await checkDocumentIds(req, snapshot)
  await checkSupportingDocuments(req, snapshot)
  await checkHeldBytes(req.payload, snapshot['supporting-files'] ?? [])
}

/** An upload may have given a held item's document ID to another document meanwhile (issue 1201). */
async function checkDocumentIds(req: PayloadRequest, snapshot: DeletedSnapshot) {
  const held = [
    ...(snapshot['lesson-bundle-versions'] ?? []).map(({ meta }) => ({ deck: null, spec: meta })),
    ...(snapshot.decks ?? []).map((deck) => ({ deck: deck.id, spec: deck })),
    ...(snapshot['deck-versions'] ?? []).map((version) => ({
      deck: relId(version.deck),
      spec: version.spec,
      aids: version,
    })),
  ].flatMap(({ deck, spec, ...rest }) =>
    deckDocumentIds(spec as DeletedDoc, 'aids' in rest ? rest.aids : undefined).map((entry) => ({
      ...entry,
      deck,
    })),
  )
  const holders = await documentIdHolders(req, held)
  const taken = held.some((entry) =>
    otherHolder(
      // Between two lesson plans, their ARES unit decides (`checkPlanIdentity`).
      entry.deck === null
        ? holders.filter(({ deck, file }) => deck !== null || file != null)
        : holders,
      entry,
      entry.deck,
    ),
  )
  if (taken) throw conflict('Another document now uses a document ID of this item.')
}

/** Whether two supporting files of one plan are for the same lesson, or both for the whole unit. */
function sameLesson(a: DeletedDoc, b: DeletedDoc) {
  const ares = (key: unknown) => typeof key === 'string' && key.startsWith('ares:')
  if (ares(a.lessonKey) && ares(b.lessonKey)) return a.lessonKey === b.lessonKey
  if (a.lessonNumber == null && !a.lessonKey) return b.lessonNumber == null && !b.lessonKey
  return (
    (a.lessonNumber != null && a.lessonNumber === b.lessonNumber) ||
    Boolean(a.lessonKey && a.lessonKey === b.lessonKey)
  )
}

/** The rule of `schoolSetup/installed.ts`: a stored file is an ARES copy only by its title. */
const hasAresName = ({ title, kind }: DeletedDoc) =>
  parseSupportingFileName(String(title))?.kind === kind

/** A newer file may have taken a held document's ID, or its place, meanwhile (issue 1215). */
async function checkSupportingDocuments(req: PayloadRequest, snapshot: DeletedSnapshot) {
  const files = snapshot['supporting-files'] ?? []
  const ids = files.flatMap(({ documentId }) =>
    typeof documentId === 'string' ? [{ id: documentId }] : [],
  )
  const holders = await documentIdHolders(req, ids)
  const usedElsewhere = 'Another document now uses a document ID of this item.'
  if (holders.some(({ file }) => file == null)) throw conflict(usedElsewhere)
  for (const file of files) {
    const { documentId, kind, lessonPlan, mimeType } = file
    // A file a person added under another name shares its place with the ARES copy.
    if (!documentId && !hasAresName(file)) continue
    // An older file may have no lesson key of its own. Its hold recorded the lesson it was on.
    const held = { ...file, lessonKey: file.lessonKey || snapshot.attachment?.lessonKey }
    const stored = await storedDocs(req, 'supporting-files', {
      or: [
        ...(documentId ? [{ documentId: { equals: documentId } }] : []),
        { lessonPlan: { equals: lessonPlan }, kind: { equals: kind } },
      ],
    })
    for (const doc of stored) {
      const samePlace =
        relId(doc.lessonPlan) === relId(lessonPlan) && doc.kind === kind && sameLesson(held, doc)
      const sameType = doc.mimeType === mimeType
      const sameDocument = Boolean(documentId) && doc.documentId === documentId
      if (sameDocument && !samePlace) throw conflict(usedElsewhere)
      // The other format of this document can be here. Another ARES document cannot. A copy without
      // an ID was replaced when this one came in, so one here now is newer. Two copies without IDs
      // can have been here together.
      const taken = sameDocument
        ? sameType
        : samePlace &&
          (doc.documentId
            ? Boolean(documentId) || sameType
            : Boolean(documentId) && sameType && hasAresName(doc))
      if (taken)
        throw conflict(
          'A newer copy of this document is already here, so this one cannot be restored.',
        )
    }
  }
}

async function writeSnapshot(req: PayloadRequest, snapshot: DeletedSnapshot) {
  // References within the group (including Official) are written once their target exists.
  // The adapter inserts native nested fields but does not run create hooks that stamp new identity.
  for (const collection of deletedKinds) {
    for (const doc of snapshot[collection] ?? []) {
      const {
        id,
        officialVersion: _officialVersion,
        officialChangedFrom: _officialChangedFrom,
        officialChangedBy: _officialChangedBy,
        author: _author,
        sourceVersion: _sourceVersion,
        mergedFrom: _mergedFrom,
        ...data
      } = doc
      await req.payload.db.create({ collection, customID: id, data, req, returning: false })
    }
  }

  const db = await txDb(req, { requireTransaction: true })
  for (const doc of snapshot['lesson-bundle-versions'] ?? []) {
    await db.execute(sql`
      UPDATE lesson_bundle_versions SET
        author_id = (SELECT id FROM users WHERE id = ${relId(doc.author)}),
        source_version_id = (SELECT id FROM lesson_bundle_versions WHERE id = ${doc.sourceVersion ?? null}),
        merged_from_id = (SELECT id FROM lesson_bundle_versions WHERE id = ${doc.mergedFrom ?? null})
      WHERE id = ${doc.id}
    `)
  }
  for (const doc of snapshot['deck-versions'] ?? []) {
    await db.execute(sql`
      UPDATE deck_versions SET
        author_id = (SELECT id FROM users WHERE id = ${relId(doc.author)}),
        source_version_id = (SELECT id FROM deck_versions WHERE id = ${doc.sourceVersion ?? null})
      WHERE id = ${doc.id}
    `)
  }
  for (const doc of snapshot['lesson-plans'] ?? []) {
    await db.execute(sql`
      UPDATE lesson_plans SET official_version_id = ${doc.officialVersion ?? null},
        official_changed_by_id = (SELECT id FROM users WHERE id = ${relId(doc.officialChangedBy)}),
        official_changed_from_id = (SELECT id FROM lesson_bundle_versions WHERE id = ${relId(doc.officialChangedFrom)})
      WHERE id = ${doc.id}
    `)
  }
  for (const doc of snapshot.decks ?? []) {
    await db.execute(sql`
      UPDATE decks SET official_version_id = ${doc.officialVersion ?? null} WHERE id = ${doc.id}
    `)
  }
}

async function restoreVersionReferences(req: PayloadRequest, { kind, snapshot }: Held) {
  if (kind !== 'lesson-bundle-versions' && kind !== 'deck-versions') return
  const [version] = snapshot[kind]!
  const db = await txDb(req, { requireTransaction: true })
  const table = kind === 'deck-versions' ? sql`deck_versions` : sql`lesson_bundle_versions`
  // FK SET NULL cleared these references. Put back links to this exact version on surviving rows.
  const { sourceOf, mergedInto, previousOfficial } = snapshot
  if (sourceOf?.length) {
    await db.execute(sql`UPDATE ${table} SET source_version_id = ${version.id}
      WHERE id IN (${sqlIdList(sourceOf)}) AND source_version_id IS NULL`)
  }
  if (kind === 'lesson-bundle-versions' && mergedInto?.length) {
    await db.execute(sql`UPDATE lesson_bundle_versions SET merged_from_id = ${version.id}
      WHERE id IN (${sqlIdList(mergedInto)}) AND merged_from_id IS NULL`)
  }
  if (previousOfficial) {
    await db.execute(sql`UPDATE lesson_plans SET official_changed_from_id = ${version.id}
      WHERE id = ${relId(version.lessonPlan)} AND official_changed_from_id IS NULL
        AND official_version_id IS NOT DISTINCT FROM ${previousOfficial.official_version_id}
        AND official_changed_at IS NOT DISTINCT FROM ${previousOfficial.changed_at}::timestamptz`)
  }
}

function constraintCode(error: unknown): unknown {
  if (typeof error !== 'object' || !error) return undefined
  if ('code' in error) return error.code
  return 'cause' in error ? constraintCode(error.cause) : undefined
}

/** The caller opens the transaction. The adminCount lock holds the caller's roles stable. */
export async function restoreDeletedItem(req: PayloadRequest, id: string): Promise<void> {
  await takeAdvisoryLock(req, 'adminCount')
  await takeAdvisoryLock(req, 'aresPlanIdentity')
  const db = await txDb(req, { requireTransaction: true })
  const [row] = rowsOf(
    await db.execute(sql`
    SELECT * FROM recently_deleted
    WHERE id = ${id} AND deleted_at > ${deletedItemsCutoff().toISOString()}
    FOR UPDATE
  `),
  ) as Held[]
  const user = await refreshCaller(req)
  if (!canUseRecentlyDeleted(user))
    throw new APIError('You do not have access to Recently deleted.', 403)
  // Scoped callers receive the same response for out-of-scope and unknown IDs.
  if (
    !row ||
    !canRestoreDeleted(
      user,
      row.kind,
      row.subject_grade,
      row.author,
      heldReplaced(row.kind, row.snapshot),
    )
  )
    throw missing()

  try {
    await lockRows(req, 'subject_grades', [row.subject_grade])
    await checkDestination(req, row)
    await writeSnapshot(req, row.snapshot)
    await restoreVersionReferences(req, row)
    await db.execute(sql`DELETE FROM recently_deleted WHERE id = ${id}`)
  } catch (error) {
    if (error instanceof ValidationError || constraintCode(error) === '23505') {
      const version = row.kind === 'lesson-bundle-versions' || row.kind === 'deck-versions'
      const detail = version
        ? 'That version number or identity is already in use.'
        : 'This item’s name, lesson or identity is already in use.'
      throw conflict(detail)
    }
    if (constraintCode(error) === '23503') {
      throw conflict('A record this item needs is gone.')
    }
    throw error
  }
}
