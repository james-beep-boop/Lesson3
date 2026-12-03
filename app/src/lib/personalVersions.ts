/**
 * "Your saved versions" on Manage (Proposal B, operator decisions 2026-10-22,
 * `docs/PLAN-forum-dialogs-and-manage-personal-work-2026-10-22.md` §6.2) — every numbered version the
 * caller saved, with what they may still do to each.
 *
 * ⚑ OWNERSHIP, NOT DELETE AUTHORITY. Manage's cleanup list ("Delete individual versions") comes from
 * `deletableVersionsWhere`, which excludes Officials and answers "what may I delete". This answers
 * "what did I save", so it is its own query: a person's own Official versions are listed (decided), and
 * so are versions in subject-grades where they no longer have editing access.
 *
 * ⚑ THE `where` IS THE CALLER'S ID, from the session user the caller passes in. Authenticated users
 * can already read numbered versions; this predicate is what keeps the list personal. `author` is
 * stamped only by save-as-new, so uploaded ARES versions (no author) never appear — a Site
 * Administrator's list is their own edits, not the catalogue.
 *
 * ⚑ FLAGS ARE COMPUTED HERE, ON THE SERVER DOCUMENT, BEFORE ANYTHING IS PROJECTED for the client
 * (Codex review of the plan, P2). `canDeleteVersionDoc` grants a teacher with editing access only when
 * `version.author === user.id`, so a projection without `author` would have hidden Delete on every
 * teacher's own versions while administrators — who pass on subject-grade alone — masked the defect.
 * The row carries the decisions, never `author`.
 *
 * ⚑ FAILS CLOSED ON AN UNRESOLVED PLAN, as the cleanup list does: when the plan's Official pointer
 * cannot be read the row is still listed (it is the caller's work) but is `official: 'unknown'`, which
 * offers neither Delete nor Compare. Unknown must never become "not Official".
 *
 * Subject-grade LABELS are left to the caller, as `listUnsavedWork` does: Manage already resolves
 * subject-grades for its other rows.
 */
import type { PayloadRequest } from 'payload'

import { isEditorFor } from '../access'
import { canDeleteVersionDoc } from '../access/versioning'
import type { User } from '../payload-types'
import { distinctIds, relId } from './relId'
import { lessonDisplayName } from './substrand'
import { deckSeries } from './versionSeries'

/**
 * What a person may do with one saved version, decided on the server document. Shared by both of
 * Manage's version lists — "Your saved versions" and the administrators' cleanup queue — so the
 * fail-closed Official rule and the access helpers live in one place (/simplify, 2026-10-23).
 */
export interface VersionActions {
  /** Whether this version is its plan's Official one; `'unknown'` when the plan could not be read. */
  official: 'yes' | 'no' | 'unknown'
  /** The baseline for Compare to Official — only for a KNOWN non-Official row whose plan has one. */
  officialVersionId: number | null
  /** Delete would be accepted: not Official (known), and `canDeleteVersionDoc` holds. */
  canDelete: boolean
  /** Editing access for the version's subject-grade: Continue editing and the `?edit=1` link. */
  canEdit: boolean
}

/** plan id → its Official version id, or null for a plan with no Official pointer. */
export type OfficialByPlan = ReadonlyMap<number, number | null>

/** `v` must carry `author` and `subjectGrade` — see the ⚑ on projection in this file's header. */
export function versionActions(
  user: User,
  v: { id: number; lessonPlan?: unknown; subjectGrade?: unknown; author?: unknown },
  officialByPlan: OfficialByPlan,
): VersionActions {
  const planId = relId(v.lessonPlan)
  const officialId = planId == null ? undefined : officialByPlan.get(planId)
  const official = officialId === undefined ? 'unknown' : officialId === v.id ? 'yes' : 'no'
  return {
    official,
    officialVersionId: official === 'no' ? officialId! : null,
    canDelete: official === 'no' && canDeleteVersionDoc(user, v),
    canEdit: isEditorFor(user, relId(v.subjectGrade) ?? undefined),
  }
}

export interface PersonalVersionRow extends VersionActions {
  id: number
  lessonPlanId: number | null
  label: string
  semver: string
  subjectGradeId: number | null
  /** ISO timestamp of the save, or null if the row has none. */
  createdAt: string | null
}

export async function listPersonalVersions(
  req: PayloadRequest,
  user: User,
): Promise<PersonalVersionRow[]> {
  const { payload } = req
  const { docs: versions } = await payload.find({
    collection: 'lesson-bundle-versions',
    overrideAccess: false,
    user,
    req,
    depth: 0,
    pagination: false,
    sort: '-createdAt',
    where: { author: { equals: user.id } },
    select: {
      title: true,
      semver: true,
      subjectGrade: true,
      lessonPlan: true,
      author: true,
      meta: { substrand_name: true },
      createdAt: true,
    },
  })
  if (versions.length === 0) return []

  const planIds = distinctIds(versions.map((v) => relId(v.lessonPlan)))
  const { docs: plans } =
    planIds.length === 0
      ? { docs: [] }
      : await payload.find({
          collection: 'lesson-plans',
          overrideAccess: false,
          user,
          req,
          depth: 0,
          pagination: false,
          where: { id: { in: planIds } },
          select: { officialVersion: true },
        })
  const officialByPlan = new Map(plans.map((p) => [p.id, relId(p.officialVersion)]))

  return versions.map((v) => ({
    id: v.id,
    lessonPlanId: relId(v.lessonPlan),
    label: lessonDisplayName(v.meta?.substrand_name, v.title),
    semver: v.semver ?? '',
    subjectGradeId: relId(v.subjectGrade),
    createdAt: v.createdAt ?? null,
    ...versionActions(user, v, officialByPlan),
  }))
}

export async function listPersonalDeckVersions(
  req: PayloadRequest,
  user: User,
): Promise<PersonalVersionRow[]> {
  const { payload } = req
  const { docs: versions } = await payload.find({
    collection: deckSeries.versions,
    overrideAccess: false,
    user,
    req,
    depth: 0,
    pagination: false,
    sort: '-createdAt',
    where: { author: { equals: user.id } },
    select: {
      deck: true,
      semver: true,
      subjectGrade: true,
      author: true,
      spec: { lesson_title_short: true },
      createdAt: true,
    },
  })
  const deckIds = distinctIds(versions.map((version) => relId(version.deck)))
  const { docs: decks } = deckIds.length
    ? await payload.find({
        collection: deckSeries.parent,
        overrideAccess: false,
        user,
        req,
        depth: 0,
        pagination: false,
        where: { id: { in: deckIds } },
        select: { officialVersion: true, lessonNumber: true, title: true },
      })
    : { docs: [] }
  const byId = new Map(decks.map((deck) => [deck.id, deck]))
  const officialByDeck = new Map(decks.map((deck) => [deck.id, relId(deck.officialVersion)]))

  return versions.map((version) => {
    const deckId = relId(version.deck)
    const deck = deckId === null ? undefined : byId.get(deckId)
    const title = version.spec?.lesson_title_short || deck?.title || 'Presentation'
    return {
      id: version.id,
      lessonPlanId: null,
      label: deck ? `Lesson ${deck.lessonNumber} · ${title}` : title,
      semver: version.semver ?? '',
      subjectGradeId: relId(version.subjectGrade),
      createdAt: version.createdAt ?? null,
      ...versionActions(user, { ...version, lessonPlan: deckId }, officialByDeck),
    }
  })
}
