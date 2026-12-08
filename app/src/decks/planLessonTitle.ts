import type { CollectionBeforeChangeHook, Payload } from 'payload'

import { deckOnPlanVersion, lessonAttachmentSelect } from '../lib/derivedLessonEffects'
import { relId } from '../lib/relId'
import { deckSeries } from '../lib/versionSeries'
import type { Deck } from '../payload-types'

/**
 * The plan lesson title a deck version was made for (issue 535).
 *
 * A deck is tied to its lesson only by sub-strand and lesson number. A plan re-import can renumber or
 * retitle lessons, and then the deck silently stays on whichever lesson now has its number. So every new
 * deck version stores the title of the lesson it was made for, read from the plan's Official version at
 * that moment. Imports and saves both create deck versions, so this hook covers both.
 *
 * Decks made before this column existed have no title, and nothing is shown for them.
 */
export const recordPlanLessonTitle: CollectionBeforeChangeHook = async ({
  data,
  operation,
  req,
}) => {
  if (operation !== 'create') return data
  // Required-field validation has already refused a deck version with no deck.
  const deckId = relId(data[deckSeries.parentKey])
  if (deckId == null) return data
  const deck = await req.payload.findByID({
    collection: deckSeries.parent,
    id: deckId,
    depth: 0,
    select: { lessonPlan: true, substrandId: true, lessonNumber: true, lessonKey: true },
    overrideAccess: true,
    req,
  })
  const planId = relId(deck.lessonPlan)
  const plan =
    planId == null
      ? null
      : await req.payload.findByID({
          collection: 'lesson-plans',
          id: planId,
          depth: 0,
          select: { officialVersion: true },
          overrideAccess: true,
          req,
        })
  const officialId = relId(plan?.officialVersion)
  const version =
    officialId == null
      ? null
      : await req.payload.findByID({
          collection: 'lesson-bundle-versions',
          id: officialId,
          depth: 0,
          select: { meta: { substrand_id: true }, ...lessonAttachmentSelect },
          overrideAccess: true,
          req,
        })
  // A corrected sub-strand ID means the Official plan is no longer the one this deck belongs to
  // (the same check as the slide download), so there is no lesson to record.
  if (version?.meta?.substrand_id?.trim() !== deck.substrandId) {
    return { ...data, planLessonTitle: null }
  }
  const shown = version && deckOnPlanVersion(deck, version)
  const title =
    shown && version?.lessons?.find(({ number }) => number === shown.lessonNumber)?.title
  return { ...data, planLessonTitle: title ?? null }
}

/**
 * The decks on a lesson page whose recorded lesson title no longer matches the lesson shown there:
 * deck id → the title the slides were made for. A deck with no recorded title is never listed. A lesson
 * that has gone from the plan counts as changed too, because its current title is missing.
 */
export async function changedPlanLessonTitles(
  payload: Payload,
  decks: Pick<Deck, 'id' | 'lessonNumber' | 'officialVersion'>[],
  lessons: { number?: number | null; title?: string | null }[],
): Promise<Map<number, string>> {
  const changed = new Map<number, string>()
  const versionIds = decks
    .map(({ officialVersion }) => relId(officialVersion))
    .filter((id): id is number => id != null)
  if (!versionIds.length) return changed
  const { docs } = await payload.find({
    collection: deckSeries.versions,
    where: { id: { in: versionIds } },
    select: { planLessonTitle: true },
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  const recorded = new Map(docs.map(({ id, planLessonTitle }) => [id, planLessonTitle] as const))
  for (const deck of decks) {
    const was = recorded.get(relId(deck.officialVersion) ?? -1)
    const now = lessons.find(({ number }) => number === deck.lessonNumber)?.title
    if (was && was !== now) changed.set(deck.id, was)
  }
  return changed
}
