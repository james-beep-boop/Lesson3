import type { AttachmentUpdate } from '../lib/derivedDocumentSave'
import {
  lessonKeysAt,
  type DocumentSnapshot,
  type LessonForDocuments,
} from '../lib/derivedLessonEffects'
import type { IngestReq } from './index'

type Retirement = {
  lessonId: string
  number?: number | null
  title?: string | null
  presentations: number
  files: number
  movesOfficial: boolean
}

export function retirementMessage({
  lessonId,
  number,
  title,
  presentations,
  files,
  movesOfficial,
}: Retirement) {
  const lesson =
    number == null ? lessonId : `Lesson ${number}${title ? `, ${title}` : ''} (${lessonId})`
  const documents = [
    presentations === 1 ? 'presentation' : presentations && `${presentations} presentations`,
    files && `${files} supporting ${files === 1 ? 'file' : 'files'}`,
  ]
    .filter(Boolean)
    .join(' and ')
  const when = movesOfficial ? '' : ' when a version without this lesson becomes Official'
  return `This release retires ${lesson}.${documents ? ` Its ${documents} will be hidden${when}.` : ''}`
}

/** Keep removed documents in the same state as a confirmed structural save. */
export async function previewLessonRetirements(
  req: IngestReq,
  plan: number,
  retiring: string[],
  releases: DocumentSnapshot[],
  official: DocumentSnapshot | undefined,
  incomingLessons: LessonForDocuments[],
  movesOfficial: boolean,
) {
  const read = {
    where: { lessonPlan: { equals: plan }, lessonNumber: { exists: true } },
    depth: 0,
    pagination: false,
    sort: 'id',
    overrideAccess: true,
    req,
  } as const
  const [{ docs: decks }, { docs: files }] = await Promise.all([
    req.payload.find({
      collection: 'decks',
      ...read,
      select: { lessonKey: true, lessonNumber: true, substrandId: true },
    }),
    req.payload.find({
      collection: 'supporting-files',
      ...read,
      select: { lessonKey: true, lessonNumber: true },
    }),
  ])
  const retirements = retiring.map((lessonId): Retirement => {
    const lesson = releases
      .flatMap((version) => version.lessons ?? [])
      .find((row) => row.lessonId === lessonId)
    return {
      lessonId,
      number: lesson?.number,
      title: lesson?.title,
      presentations: 0,
      files: 0,
      movesOfficial,
    }
  })
  const layout = official ?? releases[0]
  const updates: AttachmentUpdate[] = []
  const documents = [
    ...decks.map((doc) => ({ ...doc, collection: 'decks' as const })),
    ...files.map((doc) => ({ ...doc, collection: 'supporting-files' as const })),
  ]
  for (const doc of documents) {
    if (doc.lessonNumber == null) continue
    const matchesSubstrand = (version: DocumentSnapshot) =>
      doc.collection !== 'decks' || doc.substrandId === version.meta?.substrand_id?.trim()
    const index =
      layout && matchesSubstrand(layout)
        ? (layout.lessons?.findIndex((lesson, i) =>
            doc.lessonKey
              ? lessonKeysAt(layout, i).includes(doc.lessonKey)
              : lesson.number === doc.lessonNumber,
          ) ?? -1)
        : -1
    const lesson = layout?.lessons?.[index]
    const key = doc.lessonKey ?? (layout && lessonKeysAt(layout, index)[0])
    let aresId = key?.startsWith('ares:') ? key.slice('ares:'.length) : lesson?.lessonId
    if (key && !aresId) {
      const knownIds = new Set(
        releases
          .filter(matchesSubstrand)
          .flatMap((version) =>
            (version.lessons ?? []).flatMap((row, i) =>
              row.lessonId && lessonKeysAt(version, i).includes(key) ? [row.lessonId] : [],
            ),
          ),
      )
      if (knownIds.size === 1) [aresId] = knownIds
    }
    const retirement = retirements.find(({ lessonId }) => lessonId === aresId)
    if (retirement) {
      if (doc.collection === 'decks') retirement.presentations++
      else retirement.files++
    }
    if (!movesOfficial) {
      // Keep the current files at the same lesson. A key also keeps a legacy file
      // from appearing at a reused number when someone opens the waiting version.
      if (key && !doc.lessonKey)
        updates.push({
          collection: doc.collection,
          id: doc.id,
          lessonNumber: doc.lessonNumber,
          lessonKey: key,
        })
    } else if (retirement) {
      updates.push({
        collection: doc.collection,
        id: doc.id,
        lessonNumber: null,
        lessonKey: `ares:${retirement.lessonId}`,
      })
    } else if (key && index >= 0) {
      // Keep the survivors attached to their own lessons when their numbers shift. A legacy
      // attachment without an ARES ID keeps its old key so it cannot follow a reused number.
      const nextIndex = incomingLessons.findIndex((row) => aresId && row.lessonId === aresId)
      const lessonNumber = nextIndex < 0 ? doc.lessonNumber : nextIndex + 1
      const lessonKey = aresId ? `ares:${aresId}` : key
      if (lessonNumber !== doc.lessonNumber || lessonKey !== doc.lessonKey)
        updates.push({ collection: doc.collection, id: doc.id, lessonNumber, lessonKey })
    }
  }
  const previousNumbers: Record<number, number> = {}
  if (movesOfficial) {
    const previous = new Map(official?.lessons?.map(({ lessonId, number }) => [lessonId, number]))
    incomingLessons.forEach(({ lessonId }, i) => {
      const number = lessonId ? previous.get(lessonId) : undefined
      if (number != null) previousNumbers[i + 1] = number
    })
  }
  return { retirements, updates, previousNumbers }
}
