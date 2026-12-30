import type { Payload } from 'payload'

import { curationApprovalSelect } from '../../fields/curationApproval'
import { curationApproverName } from '../../lib/curationApproval'
import { postTagLabels } from '../../lib/discussionText'
import { relId } from '../../lib/relId'
import { deckSeries, versionRoundNote } from '../../lib/versionSeries'
import { userDisplayName } from '../../lib/widgetUser'
import type { HistoryVersion } from './VersionHistory'

/**
 * Each presentation's saved versions, newest first, as its Version history dialog reads them. The
 * presentation editor's More menu and the lesson page's Presentation menu both use it, so they list
 * the same versions with the same labels. Only the versions the caller may open are read.
 *
 * Keyed by presentation id. A presentation with no readable version has no entry.
 */
export async function findDeckHistory(
  payload: Payload,
  {
    decks,
    user,
  }: {
    decks: { id: number; round?: number | null }[]
    user: NonNullable<Parameters<Payload['find']>[0]>['user']
  },
): Promise<Map<number, HistoryVersion[]>> {
  const rounds = new Map(decks.map((deck) => [deck.id, deck.round]))
  const byDeck = new Map<number, HistoryVersion[]>()
  if (rounds.size === 0) return byDeck
  const { docs } = await payload.find({
    collection: deckSeries.versions,
    user,
    overrideAccess: false,
    depth: 1, // the author's name
    populate: { users: { name: true } },
    pagination: false,
    sort: '-createdAt',
    where: { deck: { in: [...rounds.keys()] } },
    select: {
      deck: true,
      semver: true,
      round: true,
      replacedAt: true,
      createdAt: true,
      author: true,
      changeTags: true,
      changeNote: true,
      ...curationApprovalSelect,
    },
  })
  for (const version of docs) {
    const deckId = relId(version.deck)
    if (deckId == null) continue
    const list = byDeck.get(deckId) ?? []
    list.push({
      id: version.id,
      semver: version.semver,
      createdAt: version.createdAt,
      note: versionRoundNote(deckSeries, version, rounds.get(deckId)),
      savedBy:
        version.author && typeof version.author === 'object'
          ? userDisplayName(version.author)
          : null,
      reasons: postTagLabels(version.changeTags),
      reasonNote: version.changeNote,
      curationApprovedAt: version.curationApprovedAt,
      curationApprover: curationApproverName(version),
    })
    byDeck.set(deckId, list)
  }
  return byDeck
}
