/** Resolve a page's saved-version references in a few batched, viewer-scoped reads. */
import type { Payload } from 'payload'
import { isEditorFor } from '../access'
import type { User } from '../payload-types'
import {
  isPresentationLabel,
  presentationHref,
  UNNAMED_PRESENTATION_LABEL,
  UNNAMED_VERSION_LABEL,
  type ReferenceView,
} from './lessonReference'
import { distinctIds, relId } from './relId'
import { findVersionLinkTargets } from './versionLinkTargets'
import { deckSeries, planSeries } from './versionSeries'

type Referencing = {
  refVersion?: unknown
  refDeckVersion?: unknown
  refLabel?: string | null
  refSlide?: number | null
}

interface ReferenceTarget {
  planId: number
  /** The presentation's lesson; null for a lesson plan version. */
  lessonNumber: number | null
  /** The version a readable lesson plan version was made from. */
  sourceId: number | null
}

/**
 * The lesson plan each referenced version belongs to, read as the viewer, in batches. A working copy
 * the viewer cannot read still leads to its plan or presentation when that has an Official version to
 * show instead (issue 921). Null for a deleted version, and for any other the viewer cannot read.
 */
export async function resolveReferenceTargets(
  payload: Payload,
  user: User,
  posts: Referencing[],
): Promise<(ReferenceTarget | null)[]> {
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
  const deckVersionById = new Map(readableDeckVersions.map((v) => [v.id, v]))
  const [planTargets, deckTargets] = await Promise.all([
    findVersionLinkTargets(
      payload,
      planSeries,
      versionIds.filter((id) => !byId.has(id)),
    ),
    findVersionLinkTargets(
      payload,
      deckSeries,
      deckVersionIds.filter((id) => !deckVersionById.has(id)),
    ),
  ])
  const deckIds = distinctIds([
    ...readableDeckVersions.map((v) => relId(v.deck)),
    ...deckTargets.values(),
  ])
  const fallbackPlanIds = distinctIds([...planTargets.values()])
  const [readableDecks, fallbackPlans] = await Promise.all([
    deckIds.length
      ? payload
          .find({
            collection: 'decks',
            where: { id: { in: deckIds } },
            select: {
              lessonPlan: true,
              lessonNumber: true,
              officialVersion: true,
              subjectGrade: true,
            },
            ...read,
          })
          .then((r) => r.docs)
      : [],
    fallbackPlanIds.length
      ? payload
          .find({
            collection: 'lesson-plans',
            where: { id: { in: fallbackPlanIds } },
            select: { officialVersion: true, subjectGrade: true },
            ...read,
          })
          .then((r) => r.docs)
      : [],
  ])
  const deckById = new Map(readableDecks.map((d) => [d.id, d]))
  const fallbackPlanById = new Map(fallbackPlans.map((plan) => [plan.id, plan]))
  const canFollowWorkingLink = (
    parent: { officialVersion?: unknown; subjectGrade?: unknown },
    versionId: number,
  ) => {
    const officialId = relId(parent.officialVersion)
    return (
      officialId != null &&
      officialId !== versionId &&
      !isEditorFor(user, relId(parent.subjectGrade) ?? undefined)
    )
  }

  return posts.map((post) => {
    const deckVersionId = relId(post.refDeckVersion)
    if (deckVersionId != null) {
      const deckId =
        relId(deckVersionById.get(deckVersionId)?.deck) ?? deckTargets.get(deckVersionId)
      const deck = deckId == null ? undefined : deckById.get(deckId)
      const planId = relId(deck?.lessonPlan)
      return deck &&
        planId != null &&
        (deckVersionById.has(deckVersionId) || canFollowWorkingLink(deck, deckVersionId))
        ? { planId, lessonNumber: deck.lessonNumber ?? null, sourceId: null }
        : null
    }
    const versionId = relId(post.refVersion)
    if (versionId == null) return null
    const version = byId.get(versionId)
    const fallback = fallbackPlanById.get(planTargets.get(versionId) ?? 0)
    const planId =
      relId(version?.lessonPlan) ??
      (fallback && canFollowWorkingLink(fallback, versionId) ? fallback.id : null)
    return planId == null
      ? null
      : { planId, lessonNumber: null, sourceId: relId(version?.sourceVersion) }
  })
}

/**
 * Resolve saved references in batches. Working-copy links can land on the Official with a notice
 * (issue 921). A Compare link still requires both versions to be readable by the viewer. For
 * deleted references and replaced versions the viewer cannot read, only the snapshot label remains.
 */
export async function resolveVersionReferences(
  payload: Payload,
  user: User,
  posts: Referencing[],
): Promise<(ReferenceView | null)[]> {
  const targets = await resolveReferenceTargets(payload, user, posts)
  const sourceIds = distinctIds(targets.map((target) => target?.sourceId ?? null))
  const readableSources = new Set(
    sourceIds.length
      ? (
          await payload.find({
            collection: 'lesson-bundle-versions',
            where: { id: { in: sourceIds } },
            select: { semver: true }, // any one field: only the ids of what is readable matter
            overrideAccess: false,
            user,
            depth: 0,
            pagination: false,
          })
        ).docs.map((v) => v.id)
      : [],
  )

  return posts.map((post, i) => {
    const target = targets[i]
    const deckVersionId = relId(post.refDeckVersion)
    if (deckVersionId != null) {
      return {
        label: post.refLabel ?? UNNAMED_PRESENTATION_LABEL,
        lessonHref:
          target?.lessonNumber != null
            ? presentationHref(
                target.planId,
                target.lessonNumber,
                deckVersionId,
                undefined,
                post.refSlide,
              )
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
    const label = post.refLabel ?? UNNAMED_VERSION_LABEL
    if (!target) return { label, lessonHref: null, compareHref: null }
    const { planId, sourceId } = target
    return {
      label,
      lessonHref: `/lessons/${planId}?version=${versionId}`,
      compareHref:
        sourceId != null && readableSources.has(sourceId)
          ? `/lessons/${planId}/compare?from=${sourceId}&to=${versionId}`
          : null,
    }
  })
}
