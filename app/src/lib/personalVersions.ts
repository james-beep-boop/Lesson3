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
import type { PayloadRequest, Where } from 'payload'

import { isEditorFor } from '../access'
import { canDeleteVersionDoc } from '../access/versioning'
import type { User } from '../payload-types'
import { distinctIds, relId } from './relId'
import { lessonDisplayName } from './substrand'
import { deckSeries, planSeries, versionRoundNote, type VersionSeries } from './versionSeries'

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

export interface PersonalVersionRow extends VersionActions {
  id: number
  lessonPlanId: number | null
  label: string
  semver: string
  /** "Based on an older plan" / "… presentation" for a version from before a replace (issue 770). */
  roundNote: string | null
  subjectGradeId: number | null
  /** ISO timestamp of the save, or null if the row has none. */
  createdAt: string | null
}

/** The projected version read shared by the personal lists and administrator cleanup queues. */
export async function findSeriesVersions(
  req: PayloadRequest,
  user: User,
  series: VersionSeries,
  where: Where,
) {
  const { docs } = await req.payload.find({
    collection: series.versions,
    overrideAccess: false,
    user,
    req,
    depth: 0,
    pagination: false,
    sort: '-createdAt',
    // A replaced version (issue 770) is listed in Manage → Replaced plans and presentations instead,
    // even for the Site administrator who can read it. A person's own version is never replaced.
    where: { and: [where, { replacedAt: { exists: false } }] },
    select: {
      semver: true,
      round: true,
      subjectGrade: true,
      author: true,
      createdAt: true,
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

type SeriesVersion = Awaited<ReturnType<typeof findSeriesVersions>>[number]

export async function findSeriesParents(
  req: PayloadRequest,
  user: User,
  series: VersionSeries,
  versions: SeriesVersion[],
) {
  const ids = distinctIds(versions.map((v) => v.parentId))
  if (ids.length === 0) return []
  const { docs } = await req.payload.find({
    collection: series.parent,
    overrideAccess: false,
    user,
    req,
    depth: 0,
    pagination: false,
    where: { id: { in: ids } },
    select: {
      officialVersion: true,
      round: true,
      ...(series.parent !== planSeries.parent && ({ lessonNumber: true, title: true } as const)),
    },
  })
  return docs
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
  const title = isPlan
    ? lessonDisplayName(v.meta?.substrand_name, v.title)
    : ('spec' in v && v.spec?.lesson_title_short) || parent?.title || 'Presentation'
  return {
    id: v.id,
    lessonPlanId: isPlan ? v.parentId : null,
    label: parent?.lessonNumber != null ? `Lesson ${parent.lessonNumber} · ${title}` : title,
    semver: v.semver ?? '',
    roundNote: versionRoundNote(isPlan ? planSeries : deckSeries, v, parent?.round),
    subjectGradeId: relId(v.subjectGrade),
    createdAt: v.createdAt ?? null,
    ...versionActions(user, v, parent ? relId(parent.officialVersion) : undefined),
  }
}

export async function listPersonalVersions(
  req: PayloadRequest,
  user: User,
  series: VersionSeries = planSeries,
): Promise<PersonalVersionRow[]> {
  const versions = await findSeriesVersions(req, user, series, { author: { equals: user.id } })
  const parents = await findSeriesParents(req, user, series, versions)
  const byId = new Map(parents.map((parent) => [parent.id, parent]))
  return versions.map((v) =>
    seriesVersionRow(user, v, v.parentId == null ? undefined : byId.get(v.parentId)),
  )
}
