/**
 * Manage → Lesson plans / Presentations → "Delete individual versions": an administrator's cleanup
 * queue of other people's deletable versions.
 *
 * Issue 958: on big-school data (docs/TESTING.md baseline, main e154abf) reading this queue for
 * Presentations took 3.07 s of a Site Administrator's 3.2 s Manage page, while the panel was closed.
 * Manage now only COUNTS the queue (`countCleanupCandidates`, to decide whether the panel exists) and
 * the panel reads the rows when it is first opened (`GET /api/manage/version-cleanup`), or on the
 * server when the page arrives with the panel open (`?open=`).
 *
 * ⚑ THE COUNT AND THE LIST SHARE ONE FILTER (`cleanupWhere` + `seriesVersionsWhere`; the list reads
 * it as SQL, `readCleanupVersions`, issue 1046, pinned equal by its int spec). The list then
 * keeps only rows `seriesVersionRow` marks `canDelete`. With the parent filter below, that drops
 * nothing more: every row has its parent, is not Official (`not_in` the parents' Official ids), and
 * `canDeleteVersionDoc` is the per-document form of the same `deletableVersionsWhere`. So the panel
 * shows exactly when the list it opens is not empty.
 */
import type { PayloadRequest, Where } from 'payload'

import { isSiteAdmin, subjectGradeIdsByRole } from '../access'
import { deletableVersionsWhere } from '../access/versioning'
import type { CandidateRow } from '../components/AdminDashboard/CandidateList'
import type { User } from '../payload-types'
import { formatDay } from './formatDate'
import { readCleanupVersions } from './cleanupVersionRows'
import {
  findCleanupSeriesParents,
  findSeriesParents,
  seriesVersionRow,
  seriesVersionsWhere,
} from './personalVersions'
import { distinctIds, relId } from './relId'
import type { VersionSeries } from './versionSeries'

/** Who gets a cleanup queue at all: a Site Administrator or a Subject Administrator. */
export const hasCleanupQueue = (user: User | null): user is User =>
  isSiteAdmin(user) || subjectGradeIdsByRole(user, ['subjectAdmin']).length > 0

type CleanupParent = { id: number; officialVersion?: unknown }

function cleanupWhere(deletable: Where, series: VersionSeries, parents: readonly CleanupParent[]) {
  return {
    and: [deletable, { [series.parentKey]: { in: parents.map((parent) => parent.id) } }],
  } satisfies Where
}

/** How many rows the cleanup queue would list, without reading them. `parents` as for the list. */
export async function countCleanupCandidates(
  req: PayloadRequest,
  user: User,
  series: VersionSeries,
  parents: readonly CleanupParent[],
): Promise<number> {
  const deletable = deletableVersionsWhere(user)
  if (!hasCleanupQueue(user) || deletable === false || parents.length === 0) return 0
  const { totalDocs } = await req.payload.count({
    collection: series.versions,
    overrideAccess: false,
    user,
    req,
    where: seriesVersionsWhere(cleanupWhere(deletable, series, parents), parents),
  })
  return totalDocs
}

/** The cleanup queue's rows, newest first, ready for `CandidateList`. Empty for anyone else. */
export async function listCleanupCandidates(
  req: PayloadRequest,
  user: User,
  series: VersionSeries,
): Promise<CandidateRow[]> {
  const deletable = deletableVersionsWhere(user)
  if (!hasCleanupQueue(user) || deletable === false) return []
  const parents = isSiteAdmin(user)
    ? await findSeriesParents(req, user, series, {})
    : await findCleanupSeriesParents(req, user, series)
  if (parents.length === 0) return []
  // Issue 1046: one narrow SQL read with the same filter, because Payload's read was 1-5 ms a row.
  const versions = await readCleanupVersions(req, user, series, parents)
  const parentsById = new Map(parents.map((parent) => [parent.id, parent]))
  const rows = versions.flatMap((version) => {
    const parent = version.parentId == null ? undefined : parentsById.get(version.parentId)
    const row = seriesVersionRow(user, version, parent)
    const approverId = version.curationApprovedAt ? relId(version.curationApprovedBy) : null
    return row.canDelete ? [{ row, authorId: relId(version.author), approverId }] : []
  })

  // Labels for the rows: depth-0 reads over distinct ids with the caller's access, as Manage's own
  // wave 2 does (see the ⚑ there on why not `depth`). ⚑ `users` is read as the names-only roster
  // every signed-in user may read (SPEC §8): select ONLY `name`; `email`, `roles` and `assignments`
  // are field-gated, and `lib/editorGroups.ts` stays the one trusted projection of them.
  const sgIds = distinctIds(rows.map(({ row }) => row.subjectGradeId))
  const userIds = distinctIds(rows.flatMap(({ authorId, approverId }) => [authorId, approverId]))
  const read = { overrideAccess: false, user, req, depth: 0, pagination: false } as const
  const [grades, users] = await Promise.all([
    sgIds.length
      ? req.payload.find({
          ...read,
          collection: 'subject-grades',
          where: { id: { in: sgIds } },
          select: { displayName: true },
        })
      : null,
    userIds.length
      ? req.payload.find({
          ...read,
          collection: 'users',
          where: { id: { in: userIds } },
          select: { name: true },
        })
      : null,
  ])
  const sgLabel = new Map((grades?.docs ?? []).map((sg) => [sg.id, sg.displayName ?? '']))
  const names = new Map<number, string>()
  for (const account of users?.docs ?? []) if (account.name) names.set(account.id, account.name)

  return rows.map(
    ({ row: { subjectGradeId, createdAt, official, ...row }, authorId, approverId }) => ({
      ...row,
      sgLabel: (subjectGradeId != null ? sgLabel.get(subjectGradeId) : undefined) ?? '',
      authorName: (authorId != null ? names.get(authorId) : undefined) ?? null,
      curationApprover: (approverId != null ? names.get(approverId) : undefined) ?? null,
      savedAt: createdAt ? formatDay(createdAt) : '',
      isOfficial: official === 'yes',
    }),
  )
}
