/**
 * "Your saved versions" on Manage (Proposal B, operator decisions 2026-10-22,
 * `docs/archive/PLAN-forum-dialogs-and-manage-personal-work-2026-10-22.md` §6.2) — every numbered version the
 * caller saved, with what they may still do to each.
 *
 * ⚑ OWNERSHIP, NOT DELETE AUTHORITY. Manage's cleanup list ("Delete individual versions") combines
 * `deletableVersionsWhere` with the Official pointers to answer "what may I delete". The personal
 * query asks "which of my saves can I still read". It includes a person's own Official versions
 * even if they lose editing access in that subject-grade.
 *
 * ⚑ THE `where` IS THE CALLER'S ID, from the session user the caller passes in. Collection read
 * access limits which versions are readable, and the author predicate keeps the list personal. `author` is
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
import type { PayloadRequest, Where } from 'payload'

import { isEditorFor, isSiteAdmin, subjectGradeIdsByRole } from '../access'
import { canDeleteVersionDoc } from '../access/versioning'
import type { User } from '../payload-types'
import { readLessonUserNames } from './lessonDetails'
import {
  findPersonalPresentationFavorites,
  findPresentationVersionSummaries,
  type PresentationVersionSummary,
} from './personalFavorites'
import { presentationVersionName } from './presentationVersionName'
import { distinctIds, relId } from './relId'
import { lessonDisplayName } from './substrand'
import { deckSeries, planSeries, versionRoundNote, type VersionSeries } from './versionSeries'

/**
 * What a person may do with one saved version, decided on the server document. Shared by both of
 * Manage's version lists — "Your saved versions" and the administrators' cleanup queue — so the
 * fail-closed Official rule and the access helpers live in one place (/simplify, 2026-10-23).
 */
interface VersionActions {
  /** Whether this version is its plan's Official one; `'unknown'` when the plan could not be read. */
  official: 'yes' | 'no' | 'unknown'
  /** The baseline for Compare to Official — only for a KNOWN non-Official row whose plan has one. */
  officialVersionId: number | null
  /** Delete would be accepted: not Official (known), and `canDeleteVersionDoc` holds. */
  canDelete: boolean
  /** Editing access for the version's subject-grade: Continue editing and the `?edit=1` link. */
  canEdit: boolean
}

/** `v` must carry `author` and `subjectGrade` — see the ⚑ on projection in this file's header. */
function versionActions(
  user: User,
  v: { id: number; subjectGrade?: unknown; author?: unknown },
  officialId: number | null | undefined,
): VersionActions {
  const official = officialId === undefined ? 'unknown' : officialId === v.id ? 'yes' : 'no'
  return {
    official,
    officialVersionId: official === 'no' ? officialId! : null,
    canDelete: official === 'no' && canDeleteVersionDoc(user, v),
    canEdit: isEditorFor(user, relId(v.subjectGrade) ?? undefined),
  }
}

export type PresentationFavoriteRow = {
  id: number | null
  round: number | null
  official?: PresentationVersionSummary
}

export interface PersonalVersionRow extends VersionActions {
  presentationFavorite?: PresentationFavoriteRow
  id: number
  lessonPlanId: number | null
  label: string
  semver: string
  /** "Based on an older plan" / "… presentation" for a version from before a replace (issue 770). */
  roundNote: string | null
  subjectGradeId: number | null
  /** ISO timestamp of the save, or null if the row has none. */
  createdAt: string | null
  curationApprovedAt: string | null
  curationApprover?: string | null
}

/**
 * The filter `findSeriesVersions` reads with, also used by Manage's count of the cleanup queue
 * (`lib/cleanupCandidates.ts`), so the count and the list cannot disagree.
 */
export function seriesVersionsWhere(
  where: Where,
  officialParents: readonly { officialVersion?: unknown }[] = [],
): Where {
  const officialIds = distinctIds(officialParents.map((parent) => relId(parent.officialVersion)))
  // A replaced version (issue 770) is listed in Manage → Replaced plans and presentations instead,
  // even for the Site administrator who can read it. A person's own version is never replaced.
  return {
    and: [
      where,
      { replacedAt: { exists: false } },
      ...(officialIds.length ? [{ id: { not_in: officialIds } }] : []),
    ],
  }
}

/**
 * The projected version read for the personal lists ("Your saved versions"). The administrators'
 * cleanup queue reads the same rows with SQL instead (`lib/cleanupVersionRows.ts`, issue 1046).
 *
 * ⚑ SLOW PER ROW: Payload reads each version's whole nested content whatever `select` says (see
 * `cleanupVersionRows.ts`). Fine for one person's own saves; do not use it for a school-wide list.
 */
export async function findSeriesVersions(
  req: PayloadRequest,
  user: User,
  series: VersionSeries,
  where: Where,
  officialParents: readonly { officialVersion?: unknown }[] = [],
): Promise<SeriesVersion[]> {
  const { docs } = await req.payload.find({
    collection: series.versions,
    overrideAccess: false,
    user,
    req,
    depth: 0,
    pagination: false,
    sort: '-createdAt',
    where: seriesVersionsWhere(where, officialParents),
    select: {
      semver: true,
      round: true,
      subjectGrade: true,
      author: true,
      createdAt: true,
      curationApprovedAt: true,
      ...(isSiteAdmin(user) ? { curationApprovedBy: true } : {}),
      ...(series.versions === planSeries.versions
        ? ({ lessonPlan: true, title: true, meta: { substrand_name: true } } as const)
        : ({ deck: true, spec: { lesson_title_short: true } } as const)),
    },
  })
  return docs.map((v) => ({
    ...v,
    parentId: relId('lessonPlan' in v ? v.lessonPlan : 'deck' in v ? v.deck : null),
  }))
}

/**
 * The fields `seriesVersionRow` reads from one version: what `findSeriesVersions` selects, and what
 * the cleanup queue's SQL read (`lib/cleanupVersionRows.ts`) returns in the same shape. A plan
 * version has `lessonPlan`, a presentation version has `deck`.
 */
export type SeriesVersion = {
  id: number
  semver?: string | null
  round?: number | null
  subjectGrade?: unknown
  author?: unknown
  createdAt?: string | null
  curationApprovedAt?: string | null
  curationApprovedBy?: unknown
  parentId: number | null
  lessonPlan?: unknown
  title?: string | null
  meta?: { substrand_name?: string | null } | null
  deck?: unknown
  spec?: { lesson_title_short?: string | null } | null
}

export async function findSeriesParents(
  req: PayloadRequest,
  user: User,
  series: VersionSeries,
  where: Where,
) {
  const { docs } = await req.payload.find({
    collection: series.parent,
    overrideAccess: false,
    user,
    req,
    depth: 0,
    pagination: false,
    where,
    select: {
      officialVersion: true,
      round: true,
      ...(series.parent !== planSeries.parent && ({ lessonNumber: true, title: true } as const)),
    },
  })
  return docs
}

export function findCleanupSeriesParents(req: PayloadRequest, user: User, series: VersionSeries) {
  // An administrator can also delete their own saves in grades where they have editing access.
  const subjectGradeIds = subjectGradeIdsByRole(user, ['subjectAdmin', 'editor'])
  return findSeriesParents(req, user, series, { subjectGrade: { in: subjectGradeIds } })
}

export function seriesVersionRow(
  user: User,
  v: SeriesVersion,
  parent?: {
    officialVersion?: unknown
    lessonNumber?: number | null
    title?: string
    round?: number | null
  },
): PersonalVersionRow {
  const isPlan = 'lessonPlan' in v
  const label = isPlan
    ? lessonDisplayName(v.meta?.substrand_name, v.title)
    : presentationVersionName(v.spec?.lesson_title_short, parent)
  return {
    id: v.id,
    lessonPlanId: isPlan ? v.parentId : null,
    label,
    semver: v.semver ?? '',
    roundNote: versionRoundNote(isPlan ? planSeries : deckSeries, v, parent?.round),
    subjectGradeId: relId(v.subjectGrade),
    createdAt: v.createdAt ?? null,
    curationApprovedAt: v.curationApprovedAt ?? null,
    ...versionActions(user, v, parent ? relId(parent.officialVersion) : undefined),
  }
}

export async function listPersonalVersions(
  req: PayloadRequest,
  user: User,
  series: VersionSeries = planSeries,
): Promise<PersonalVersionRow[]> {
  const versions = await findSeriesVersions(req, user, series, { author: { equals: user.id } })
  const ids = distinctIds(versions.map((v) => v.parentId))
  const parents = ids.length ? await findSeriesParents(req, user, series, { id: { in: ids } }) : []
  const byId = new Map(parents.map((parent) => [parent.id, parent]))
  const approvers = isSiteAdmin(user)
    ? await readLessonUserNames(
        req.payload,
        user,
        versions.map((v) => (v.curationApprovedAt ? relId(v.curationApprovedBy) : null)),
      )
    : undefined
  const favorites =
    series === deckSeries
      ? await findPersonalPresentationFavorites(req.payload, user, ids)
      : undefined
  const officialVersions = favorites?.size
    ? await findPresentationVersionSummaries(
        req.payload,
        user,
        distinctIds(Array.from(favorites.keys(), (id) => relId(byId.get(id)?.officialVersion))),
      )
    : undefined
  return versions.map((v) => {
    const parent = v.parentId == null ? undefined : byId.get(v.parentId)
    const row = seriesVersionRow(user, v, parent)
    const approverId = v.curationApprovedAt ? relId(v.curationApprovedBy) : null
    if (approvers && approverId != null) row.curationApprover = approvers.get(approverId) ?? null
    if (favorites && v.parentId != null) {
      const favorite = favorites.get(v.parentId)
      const starred = favorite?.versionId === v.id
      row.presentationFavorite = {
        id: starred ? favorite.id : null,
        round: v.round ?? null,
        official: starred ? officialVersions?.get(relId(parent?.officialVersion) ?? -1) : undefined,
      }
    }
    return row
  })
}
