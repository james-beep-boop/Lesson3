/** Resolve a page's saved-version references in a few batched, viewer-scoped reads. */
import type { Payload } from 'payload'
import type { User } from '../payload-types'
import {
  isPresentationLabel,
  presentationHref,
  UNNAMED_PRESENTATION_LABEL,
  type ReferenceView,
} from './lessonReference'
import { distinctIds, relId } from './relId'

type Referencing = { refVersion?: unknown; refDeckVersion?: unknown; refLabel?: string | null }

/**
 * Resolve every reference on a page at once, as the viewer: one read for the referenced versions, one for
 * their sources; and for presentation references (issue 654), one for the presentation versions and one
 * for their presentations.
 *
 * ⚑ A NULL OR UNREADABLE `refVersion` GETS NO LINK AT ALL — not a lesson link (which would open the
 * Official version instead) and not Compare changes (GPT review 2026-10-09). The snapshot label still says
 * what it was. The same holds for a presentation reference.
 */
export async function resolveVersionReferences(
  payload: Payload,
  user: User,
  posts: Referencing[],
): Promise<(ReferenceView | null)[]> {
  const read = { overrideAccess: false, user, depth: 0, pagination: false } as const
  const versionIds = distinctIds(posts.map((p) => relId(p.refVersion)))
  const deckVersionIds = distinctIds(posts.map((p) => relId(p.refDeckVersion)))
  const [readable, readableDeckVersions] = await Promise.all([
    versionIds.length
      ? payload
          .find({
            collection: 'lesson-bundle-versions',
            where: { id: { in: versionIds } },
            select: { lessonPlan: true, sourceVersion: true },
            ...read,
          })
          .then((r) => r.docs)
      : [],
    deckVersionIds.length
      ? payload
          .find({
            collection: 'deck-versions',
            where: { id: { in: deckVersionIds } },
            select: { deck: true },
            ...read,
          })
          .then((r) => r.docs)
      : [],
  ])
  const byId = new Map(readable.map((v) => [v.id, v]))
  const sourceIds = distinctIds(readable.map((v) => relId(v.sourceVersion)))
  const deckIds = distinctIds(readableDeckVersions.map((v) => relId(v.deck)))
  const [readableSources, readableDecks] = await Promise.all([
    sourceIds.length
      ? payload
          .find({
            collection: 'lesson-bundle-versions',
            where: { id: { in: sourceIds } },
            select: { semver: true }, // any one field: only the ids of what is readable matter
            ...read,
          })
          .then((r) => new Set(r.docs.map((v) => v.id)))
      : new Set<number>(),
    deckIds.length
      ? payload
          .find({
            collection: 'decks',
            where: { id: { in: deckIds } },
            select: { lessonPlan: true, lessonNumber: true },
            ...read,
          })
          .then((r) => r.docs)
      : [],
  ])
  const deckById = new Map(readableDecks.map((d) => [d.id, d]))
  const deckVersionById = new Map(readableDeckVersions.map((v) => [v.id, v]))

  return posts.map((post) => {
    const deckVersionId = relId(post.refDeckVersion)
    if (deckVersionId != null) {
      const label = post.refLabel ?? UNNAMED_PRESENTATION_LABEL
      const deck = deckById.get(relId(deckVersionById.get(deckVersionId)?.deck) ?? -1)
      const planId = relId(deck?.lessonPlan)
      return {
        label,
        lessonHref:
          deck?.lessonNumber != null && planId != null
            ? presentationHref(planId, deck.lessonNumber, deckVersionId)
            : null,
        compareHref: null,
        presentation: true,
      }
    }
    const versionId = relId(post.refVersion)
    if (versionId == null && !post.refLabel) return null
    // A deleted presentation version leaves only its label: still a presentation, still unavailable.
    if (versionId == null && isPresentationLabel(post.refLabel)) {
      return { label: post.refLabel!, lessonHref: null, compareHref: null, presentation: true }
    }
    const label = post.refLabel ?? 'A lesson version'
    const version = versionId == null ? undefined : byId.get(versionId)
    const planId = relId(version?.lessonPlan)
    if (!version || planId == null) return { label, lessonHref: null, compareHref: null }
    const sourceId = relId(version.sourceVersion)
    return {
      label,
      lessonHref: `/lessons/${planId}?version=${version.id}`,
      compareHref:
        sourceId != null && readableSources.has(sourceId)
          ? `/lessons/${planId}/compare?from=${sourceId}&to=${version.id}`
          : null,
    }
  })
}
