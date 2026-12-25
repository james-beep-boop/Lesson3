/**
 * Where else a presentation can be opened (issue 654). A presentation reference lands on the lesson
 * plan's Official version (David, 2026-12-07), but a presentation can belong to a lesson that version
 * no longer has: a retained version has five lessons and the Official one four. The presentation is
 * still readable, so the page offers the newest version of the plan the reader can read that does
 * have its lesson, instead of only saying it is unavailable.
 */
import type { Payload, Where } from 'payload'

import type { Deck, User } from '../payload-types'
import { nullOnNotVisible } from './readBundle'
import { deckOnPlanVersion, lessonAttachmentSelect } from './derivedLessonEffects'
import { relId } from './relId'

/** Versions read per query: a match is nearly always among the newest few. */
const PAGE_SIZE = 20

interface PresentationElsewhere {
  /** The plan version to open it with, and its number for the link's words. */
  versionId: number
  semver: string | null
  lessonNumber: number
}

/**
 * The newest version of `planId` the reader can read that has the lesson of presentation `deckId`
 * (same sub-strand, same lesson number, as the lesson page matches them), or null when there is none
 * or the presentation is not one of this plan's.
 */
export async function planVersionWithPresentation(
  payload: Payload,
  { user, planId, deckId }: { user: User; planId: number; deckId: number },
): Promise<PresentationElsewhere | null> {
  const access = { overrideAccess: false, user, depth: 0 } as const
  const deck = await payload
    .findByID({
      collection: 'decks',
      id: deckId,
      ...access,
      select: { lessonPlan: true, substrandId: true, lessonNumber: true, lessonKey: true },
    })
    .catch(nullOnNotVisible)
  if (!deck || deck.lessonNumber == null || relId(deck.lessonPlan) !== planId) return null
  const match = await findPresentationLesson(payload, user, planId, deck)
  if (!match) return null
  return {
    versionId: match.version.id,
    semver: match.version.semver ?? null,
    lessonNumber: match.lessonNumber,
  }
}

/** The library already has the readable deck and needs the matching sub-strand for its row. */
export async function findPresentationLesson(
  payload: Payload,
  user: User,
  planId: number,
  deck: Pick<Deck, 'substrandId' | 'lessonNumber' | 'lessonKey'>,
) {
  const access = { overrideAccess: false, user, depth: 0 } as const
  // Matched as the lesson page and the downloads match them: the version's sub-strand ID trimmed,
  // since an import keeps the spaces around it. A query cannot trim, so the plan's versions are read
  // newest first, a page at a time, and the first match taken (usually on the first page). Each page
  // continues after the last row read (its save time, then id), not at an offset: a version deleted
  // or added above it meanwhile cannot shift a match past the page boundary.
  let where: Where = { lessonPlan: { equals: planId } }
  for (;;) {
    const { docs } = await payload.find({
      collection: 'lesson-bundle-versions',
      where,
      sort: ['-createdAt', '-id'],
      limit: PAGE_SIZE,
      pagination: false,
      ...access,
      select: {
        semver: true,
        createdAt: true,
        title: true,
        meta: { substrand_id: true, substrand_name: true },
        unit: { strand: true },
        ...lessonAttachmentSelect,
      },
    })
    for (const version of docs) {
      const shown = deckOnPlanVersion(deck, version)
      if (shown) return { version, lessonNumber: shown.lessonNumber }
    }
    if (docs.length < PAGE_SIZE) return null
    const last = docs[docs.length - 1]
    where = {
      and: [
        { lessonPlan: { equals: planId } },
        {
          or: [
            { createdAt: { less_than: last.createdAt } },
            { and: [{ createdAt: { equals: last.createdAt } }, { id: { less_than: last.id } }] },
          ],
        },
      ],
    }
  }
}
