import { createHmac, randomUUID } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { APIError, type PayloadRequest } from 'payload'

import { officialAttachmentLayout } from '../hooks/derivedDocumentAttachment'
import { canonicalJson } from './canonicalJson'
import {
  attachedLessonNumber,
  attachmentSubstrandMatches,
  derivedLessonEffects,
  lessonKeysAt,
  lessonStructureChanged,
  localLessonKey,
  matchLessons,
  type DerivedDocument,
  type DerivedEffect,
  type DocumentSnapshot,
} from './derivedLessonEffects'
import { rowsOf, sqlIdList, txDb, type TxSource } from './txDb'

export function nextLessonKeys(source: DocumentSnapshot, candidate: DocumentSnapshot) {
  const before = source.lessons ?? []
  const after = candidate.lessons ?? []
  const keys: (string | undefined)[] = Array.from({ length: after.length })
  for (const [oldIndex, newIndex] of matchLessons(before, after)) {
    keys[newIndex] = localLessonKey(source, oldIndex)
  }
  return keys.map((key) => key ?? `local:${randomUUID()}`)
}

export type AttachmentUpdate = {
  collection: DerivedDocument['collection']
  id: number
  lessonNumber: number | null
  lessonKey: string
}

/**
 * The presentations among `deckIds` with Aids in ANY of their versions: old, newest, Official or
 * not, replaced or not. One query, however long each presentation's history is.
 *
 * ⚑ "ANY VERSION", NOT "THE OFFICIAL ONE". This is the `hasAids` of the save confirmation below (it
 * is signed into the HMAC), and it decides whether a warning says "and its teacher aids". It is not
 * the lesson page's check, which looks only at the Official version; do not merge the two.
 */
export async function presentationsWithAids(
  req: TxSource,
  deckIds: readonly number[],
): Promise<Set<number>> {
  if (!deckIds.length) return new Set()
  const db = await txDb(req)
  const rows = rowsOf(
    await db.execute(sql`SELECT DISTINCT v.deck_id AS deck FROM deck_versions v
      WHERE v.deck_id IN (${sqlIdList(deckIds)})
        AND EXISTS (SELECT FROM deck_versions_aids a WHERE a._parent_id = v.id)`),
  )
  return new Set(rows.map(({ deck }) => Number(deck)))
}

/** Run under the plan lock. The source and candidate still have their original form row IDs. */
export async function checkDerivedSave(
  req: PayloadRequest,
  planId: number,
  source: DocumentSnapshot & { id: number },
  candidate: DocumentSnapshot,
  comparable: string,
) {
  const read = {
    where: { lessonPlan: { equals: planId }, lessonNumber: { exists: true } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
    sort: 'id',
    req,
  } as const
  const [{ docs: decks }, { docs: files }] = await Promise.all([
    req.payload.find({
      collection: 'decks',
      ...read,
      select: {
        title: true,
        substrandId: true,
        lessonNumber: true,
        lessonKey: true,
        officialVersion: true,
      },
    }),
    req.payload.find({
      collection: 'supporting-files',
      ...read,
      select: { title: true, lessonNumber: true, lessonKey: true },
    }),
  ])
  if (!decks.length && !files.length) return { effects: [], confirmation: '', updates: [] }
  const decksWithAids = await presentationsWithAids(
    req,
    decks.map(({ id }) => id),
  )
  const attachments = [
    ...decks.map((deck) => ({
      ...deck,
      collection: 'decks' as const,
      hasAids: decksWithAids.has(deck.id),
    })),
    ...files.map((file) => ({ ...file, collection: 'supporting-files' as const })),
  ]
  const before = source.lessons ?? []
  const after = candidate.lessons ?? []
  const matches = matchLessons(before, after)
  const structural = lessonStructureChanged(before, after, matches)
  const official = attachments.some((doc) => !doc.lessonKey)
    ? ((await officialAttachmentLayout(req, planId)) ?? source)
    : source
  const updates: AttachmentUpdate[] = []
  const index: DerivedDocument[] = []
  const lostAttachments: DerivedEffect[] = []
  for (const doc of attachments) {
    if (doc.lessonNumber == null) continue
    if (!attachmentSubstrandMatches(doc, source)) continue
    const legacyIndex =
      official.lessons?.findIndex((lesson) => lesson.number === doc.lessonNumber) ?? -1
    const sourceIndex = before.findIndex((lesson) => lesson.number === doc.lessonNumber)
    const lessonKey =
      doc.lessonKey ??
      lessonKeysAt(official, legacyIndex)[0] ??
      lessonKeysAt(source, sourceIndex)[0]
    const matchedNumber = lessonKey ? attachedLessonNumber({ ...doc, lessonKey }, source) : null
    const sourceNumber =
      matchedNumber ?? (!structural && !doc.lessonKey && sourceIndex >= 0 ? doc.lessonNumber : null)
    const document: DerivedDocument = {
      id: doc.id,
      collection: doc.collection,
      title: doc.title,
      lessonNumber: sourceNumber ?? doc.lessonNumber,
      hasAids: doc.collection === 'decks' && doc.hasAids,
    }
    if (sourceNumber !== null) {
      index.push(document)
    }
    if (!structural) continue
    // A legacy document may already be stranded on a number no surviving source can identify.
    // Park it before that number can be reused by a newly added lesson.
    if (!lessonKey) {
      lostAttachments.push({
        reason: `Lesson ${doc.lessonNumber} could not be found. This document will be hidden.`,
        documents: [document],
      })
      updates.push({
        collection: doc.collection,
        id: doc.id,
        lessonNumber: null,
        lessonKey: `missing:${doc.id}`,
      })
      continue
    }
    if (sourceNumber === null && !doc.lessonKey && sourceIndex >= 0) {
      lostAttachments.push({
        reason: `This document does not match Lesson ${doc.lessonNumber} in this version. It will only show in versions with its own lesson.`,
        documents: [document],
      })
    }
    const nextIndex = sourceNumber === null ? undefined : matches.get(sourceNumber - 1)
    const lessonNumber =
      sourceNumber === null || nextIndex === sourceNumber - 1
        ? doc.lessonNumber
        : nextIndex === undefined
          ? null
          : nextIndex + 1
    if (lessonNumber !== doc.lessonNumber || lessonKey !== doc.lessonKey)
      updates.push({ collection: doc.collection, id: doc.id, lessonNumber, lessonKey })
  }

  // A different branch may already be using a number for a lesson absent from this source.
  // Leave every attachment intact and ask the administrator to start from a version with both.
  const deckNumbers = new Set<string>()
  const deckUpdates = new Map(
    updates.filter((doc) => doc.collection === 'decks').map((doc) => [doc.id, doc]),
  )
  for (const deck of decks) {
    const update = deckUpdates.get(deck.id)
    const number = update ? update.lessonNumber : deck.lessonNumber
    if (number == null) continue
    const slot = `${deck.substrandId}:${number}`
    if (deckNumbers.has(slot)) {
      throw new APIError(
        'These lesson numbers are already in use by presentations from another version. Open the version with those lessons before moving them.',
        409,
      )
    }
    deckNumbers.add(slot)
  }

  const effects = [...derivedLessonEffects(source, candidate, index), ...lostAttachments]
  const confirmation = createHmac('sha256', req.payload.secret)
    .update(canonicalJson([req.user?.id, source.id, comparable, effects, updates, attachments]))
    .digest('hex')
  return { effects, confirmation, updates }
}

/** Vacate occupied deck slots first, so swaps fit the existing unique index. */
export async function updateDerivedAttachments(
  req: Partial<PayloadRequest> & Pick<PayloadRequest, 'payload'>,
  updates: AttachmentUpdate[],
) {
  if (!updates.length) return
  const db = await txDb(req, { requireTransaction: true })
  const decks = updates.filter((doc) => doc.collection === 'decks')
  if (decks.length) {
    await db.execute(sql`UPDATE decks SET lesson_number = NULL
      WHERE id IN (${sql.join(
        decks.map(({ id }) => sql`${id}`),
        sql`, `,
      )})`)
  }
  for (const { collection, id, lessonKey, lessonNumber } of updates) {
    const table = collection === 'decks' ? sql`decks` : sql`supporting_files`
    await db.execute(sql`UPDATE ${table}
      SET lesson_number = ${lessonNumber}, lesson_key = ${lessonKey}, updated_at = now()
      WHERE id = ${id}`)
  }
}
