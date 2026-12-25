import type { AttachmentUpdate } from '../lib/derivedDocumentSave'
import {
  attachmentSubstrandMatches,
  localLessonKey,
  matchLessons,
  type DocumentSnapshot,
  type LessonForDocuments,
} from '../lib/derivedLessonEffects'
import type { IngestReq } from './types'

/** Carry the old lesson keys onto a renumbered release. An unkeyed file needs a key so it
 * follows the same lesson on the new release and still shows on the old snapshots. */
export async function previewRenumberedAttachments(
  req: IngestReq,
  plan: number,
  official: DocumentSnapshot,
  number: string,
  lessons: LessonForDocuments[],
) {
  const renumbered = official.meta?.substrand_id?.trim() !== number
  if (!renumbered && !official.lessonKeys?.length) return
  const matches = matchLessons(official.lessons ?? [], lessons)
  // Unmatched rows get their permanent IDs as keys. The preview must be deterministic.
  const lessonKeys = lessons.map((row) => `ares:${row.lessonId}`)
  const previousNumbers: Record<number, number> = {}
  for (const [before, after] of matches) {
    lessonKeys[after] = localLessonKey(official, before)!
    previousNumbers[after + 1] = before + 1
  }
  const updates: AttachmentUpdate[] = []
  if (renumbered) {
    const read = {
      where: {
        lessonPlan: { equals: plan },
        lessonKey: { exists: false },
        lessonNumber: { exists: true },
      },
      select: { lessonNumber: true },
      depth: 0,
      sort: 'id',
      pagination: false,
      req,
    } as const
    const [{ docs: decks }, { docs: files }] = await Promise.all([
      req.payload.find({
        ...read,
        collection: 'decks',
        select: { ...read.select, substrandId: true },
      }),
      req.payload.find({ ...read, collection: 'supporting-files' }),
    ])
    const documents = [
      ...decks.map((doc) => ({ ...doc, collection: 'decks' as const })),
      ...files.map((doc) => ({ ...doc, collection: 'supporting-files' as const })),
    ]
    for (const doc of documents) {
      if (!attachmentSubstrandMatches(doc, official)) continue
      const index =
        official.lessons?.findIndex((lesson) => lesson.number === doc.lessonNumber) ?? -1
      const lessonKey = localLessonKey(official, index)
      if (lessonKey && doc.lessonNumber != null)
        updates.push({
          id: doc.id,
          collection: doc.collection,
          lessonNumber: doc.lessonNumber,
          lessonKey,
        })
    }
  }
  return { lessonKeys, updates, previousNumbers }
}
