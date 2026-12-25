import type { Payload, Where } from 'payload'

import type { Deck, DeckVersion, User } from '../payload-types'
import { presentationHref } from './lessonReference'
import type { LessonRow } from './substrand'
import { relId } from './relId'

export type PresentationVersionSummary = Pick<DeckVersion, 'id' | 'semver' | 'round'>

/** Personal stars, not the administrative collection view (Site Admins can read all rows there). */
export function findPersonalFavorites(
  payload: Payload,
  { user, versionId }: { user: User; versionId?: number },
) {
  const owner: Where = { user: { equals: user.id } }
  return payload.find({
    collection: 'favorites',
    where: {
      and: [owner, { version: versionId == null ? { exists: true } : { equals: versionId } }],
    },
    overrideAccess: false,
    user,
    depth: 0,
    ...(versionId == null ? { pagination: false } : { limit: 1 }),
    select: { version: true },
  })
}

/** Presentation stars for the caller and optionally limited to the decks on one lesson page. */
export async function findPersonalPresentationFavorites(
  payload: Payload,
  user: User,
  deckIds?: number[],
) {
  if (deckIds?.length === 0) return new Map<number, { id: number; versionId: number }>()
  const { docs } = await payload.find({
    collection: 'favorites',
    where: { user: { equals: user.id }, deck: deckIds ? { in: deckIds } : { exists: true } },
    overrideAccess: false,
    user,
    depth: 0,
    pagination: false,
    select: { deck: true, deckVersion: true },
  })
  return new Map(
    docs.flatMap(({ id, deck, deckVersion }) => {
      const deckId = relId(deck)
      const versionId = relId(deckVersion)
      return deckId == null || versionId == null ? [] : [[deckId, { id, versionId }] as const]
    }),
  )
}

/** A version number can be shown beside a star only while its owner can still read that version. */
export async function findPresentationVersionSummaries(
  payload: Payload,
  user: User,
  ids: number[],
) {
  if (!ids.length) return new Map<number, PresentationVersionSummary>()
  const { docs } = await payload.find({
    collection: 'deck-versions',
    where: { id: { in: ids } },
    overrideAccess: false,
    user,
    depth: 0,
    pagination: false,
    select: { semver: true, round: true },
  })
  return new Map<number, PresentationVersionSummary>(docs.map((doc) => [doc.id, doc]))
}

type PresentationStar = { id: number; versionId: number; semver: string }

/** Resolve only readable stars. The summary lookup skips the database for an empty list. */
export async function findLibraryPresentationFavorites(payload: Payload, user: User) {
  const stars = await findPersonalPresentationFavorites(payload, user)
  const versions = await findPresentationVersionSummaries(
    payload,
    user,
    Array.from(stars.values(), (star) => star.versionId),
  )
  const readable = new Map<number, PresentationStar>()
  for (const [deckId, star] of stars) {
    const version = versions.get(star.versionId)
    if (version) readable.set(deckId, { ...star, semver: version.semver })
  }
  return readable
}

/** Reuse the plan's curriculum context without exposing its actions on a presentation. */
export function presentationFavoriteRow(
  row: LessonRow,
  deck: Pick<Deck, 'title' | 'officialVersion'> & { lessonNumber: number },
  star: PresentationStar,
  retainedVersionId?: number,
): LessonRow {
  return {
    ...row,
    presentation: { title: deck.title, lessonNumber: deck.lessonNumber },
    versionId: star.versionId,
    pinnedSemver: relId(deck.officialVersion) === star.versionId ? undefined : star.semver,
    href: retainedVersionId
      ? `/lessons/${row.id}?version=${retainedVersionId}&presentation=${star.versionId}#lesson-${deck.lessonNumber}`
      : presentationHref(Number(row.id), deck.lessonNumber, star.versionId),
    canEdit: false,
    deliverables: undefined,
    supportingFiles: undefined,
    lessonTitles: undefined,
  }
}
