import type { Payload, Where } from 'payload'

import type { DeckVersion, User } from '../payload-types'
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

/** Presentation stars for the caller and just the presentations shown on this page. */
export async function findPersonalPresentationFavorites(
  payload: Payload,
  user: User,
  deckIds: number[],
) {
  if (!deckIds.length) return new Map<number, { id: number; versionId: number }>()
  const { docs } = await payload.find({
    collection: 'favorites',
    where: { user: { equals: user.id }, deck: { in: deckIds } },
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
