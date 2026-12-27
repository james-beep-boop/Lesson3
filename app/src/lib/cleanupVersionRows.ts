/**
 * The versions in Manage's "Delete individual versions" queue, read with one narrow SQL statement
 * (issue 1046).
 *
 * ⚑ RAW SQL, AND WHY (the Payload-first rule's named gap). Payload's Postgres read of a version
 * collection ignores `select` for the nested rows: it still reads and assembles each version's whole
 * content (a presentation's `spec` with its slides and their arrays, a plan's lessons), about 1-5 ms a
 * row whatever `select` asks for. On big-school data the Presentations queue (3,640 rows) took 3.6 s
 * that way; the same columns in SQL take milliseconds.
 *
 * ⚑ SAME ROWS AS THE PAYLOAD READ IT REPLACES, which was `findSeriesVersions` with
 * `cleanupWhere(deletableVersionsWhere(user), …)` and the caller's read access. SQL skips Payload's
 * access rules, so the statement spells out each part:
 *   - not replaced (`seriesVersionsWhere`, `deletableVersionsWhere` and the read rule all say so);
 *   - its plan or presentation is one of `parents`, read before with the caller's access;
 *   - not one of those parents' Official versions;
 *   - `deletableVersionsWhere`: a Site administrator any; otherwise a version in a subject-grade the
 *     caller administers, or one they wrote in a subject-grade where they have editing access.
 * The read rule (`lib/versionReadAccess.ts`) adds nothing: it lets a non-Site administrator read
 * every unreplaced version in a subject-grade where they administer or edit, which the last point
 * already requires. `listCleanupCandidates` then keeps only rows `canDeleteVersionDoc` allows, the
 * per-document form of the same rule, so a drift here can hide a row but never offer a wrong Delete.
 * `tests/int/cleanupVersionRows.int.spec.ts` pins the rows against the Payload read.
 */
import { sql } from '@payloadcms/db-postgres'
import type { PayloadRequest } from 'payload'

import { isSiteAdmin, subjectGradeIdsByRole } from '../access'
import type { User } from '../payload-types'
import type { SeriesVersion } from './personalVersions'
import { distinctIds, relId } from './relId'
import { rowsOf, sqlIdList, txDb } from './txDb'
import { planSeries, type VersionSeries } from './versionSeries'

const id = (value: unknown) => (value == null ? null : Number(value))

/** `deletableVersionsWhere(user)` as SQL, or null when the caller may delete nothing. */
function deletableSql(user: User) {
  if (isSiteAdmin(user)) return sql`TRUE`
  const adminIds = subjectGradeIdsByRole(user, ['subjectAdmin'])
  const editorIds = subjectGradeIdsByRole(user, ['editor'])
  const grants = [
    ...(adminIds.length ? [sql`v."subject_grade_id" IN (${sqlIdList(adminIds)})`] : []),
    ...(editorIds.length
      ? [sql`(v."subject_grade_id" IN (${sqlIdList(editorIds)}) AND v."author_id" = ${user.id})`]
      : []),
  ]
  return grants.length ? sql`(${sql.join(grants, sql` OR `)})` : null
}

/**
 * The cleanup queue's versions under `parents`, newest first, in the shape `findSeriesVersions`
 * returns. Call only after deciding the caller has a cleanup queue (`listCleanupCandidates`).
 */
export async function readCleanupVersions(
  req: PayloadRequest,
  user: User,
  series: VersionSeries,
  parents: readonly { id: number; officialVersion?: unknown }[],
): Promise<SeriesVersion[]> {
  const deletable = deletableSql(user)
  if (!deletable || parents.length === 0) return []
  const isPlan = series.versions === planSeries.versions
  const officialIds = distinctIds(parents.map((parent) => relId(parent.officialVersion)))
  const parentColumn = sql`v.${sql.identifier(series.parentColumn)}`
  const db = await txDb(req)
  const rows = rowsOf(
    await db.execute(sql`
      SELECT v."id", v."semver", v."round", v."subject_grade_id", v."author_id",
        to_char(v."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "created_at",
        to_char(v."curation_approved_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "curation_approved_at",
        ${isSiteAdmin(user) ? sql`v."curation_approved_by_id",` : sql``}
        ${parentColumn} AS "parent_id",
        ${isPlan ? sql`v."title", v."meta_substrand_name"` : sql`v."spec_lesson_title_short"`}
      FROM ${sql.identifier(series.versionsTable)} v
      WHERE v."replaced_at" IS NULL
        AND ${parentColumn} IN (${sqlIdList(parents.map((parent) => parent.id))})
        ${officialIds.length ? sql`AND v."id" NOT IN (${sqlIdList(officialIds)})` : sql``}
        AND ${deletable}
      ORDER BY v."created_at" DESC, v."id" DESC
    `),
  )
  return rows.map((row) => {
    const text = (value: unknown) => (value == null ? null : String(value))
    const common = {
      id: Number(row.id),
      semver: row.semver == null ? null : String(row.semver),
      round: row.round == null ? null : Number(row.round),
      subjectGrade: id(row.subject_grade_id),
      author: id(row.author_id),
      createdAt: text(row.created_at),
      curationApprovedAt: text(row.curation_approved_at),
      curationApprovedBy: id(row.curation_approved_by_id),
      parentId: id(row.parent_id),
    }
    return isPlan
      ? {
          ...common,
          lessonPlan: common.parentId,
          title: text(row.title),
          meta: { substrand_name: text(row.meta_substrand_name) },
        }
      : {
          ...common,
          deck: common.parentId,
          spec: { lesson_title_short: text(row.spec_lesson_title_short) },
        }
  })
}
