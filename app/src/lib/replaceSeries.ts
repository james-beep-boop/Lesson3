/**
 * Replace a lesson plan's or presentation's Official with a new 1.0.0 (issue 770, operator decision
 * 2026-12-12). The one writer of rounds and replaced versions (`fields/versionRound.ts`), shared by
 * the upload paths for plans (#771) and presentations (#772).
 *
 * What it does, in the caller's transaction and under the parent's row lock:
 *   1. creates the incoming version as 1.0.0 in the parent's NEXT round, with `sourceVersion` = the
 *      old Official, so lineage and Combine's three-way merge still find their shared ancestor;
 *   2. stamps `replacedAt` on every IMPORTED version of the older rounds (plans: one with a release
 *      fingerprint; presentations: one with no author). A version a person saved is never stamped,
 *      deleted or changed; it stays in its round and lists show "Based on an older plan";
 *   3. moves the parent to the new round and makes the new version Official.
 *
 * ⚑ A TRUSTED WRITER. It authorizes nobody: the caller has checked who may replace (uploads:
 * Site administrators, under the upload locks and its password confirmation) before calling it. It
 * also leaves the new Official's prewarm to the caller, which knows when its transaction commits.
 *
 * ⚑ SQL FOR THE TWO SYSTEM COLUMNS, not `payload.update`: versions are immutable to every
 * authenticated update (`access/versionImmutability.ts`), and the stamp must not touch content,
 * numbers, authors, dates or cached files. The same reason `adoptVersionIdentity` writes in SQL.
 */
import { sql } from '@payloadcms/db-postgres'
import { APIError, type PayloadRequest } from 'payload'

import { relId } from './relId'
import { lockRows, rowsOf, txDb } from './txDb'
import type { VersionSeries } from './versionSeries'

export type IncomingVersion = {
  /** The new version's content. Parent, grade, round, number and source are set here. */
  data: Record<string, unknown>
  /** Request context for the create only: a plan's release fingerprint, a presentation's import. */
  context?: Record<string, unknown>
  /** Also written on the parent with the new Official (a plan's title, a deck's import fingerprint). */
  parentData?: Record<string, unknown>
  /** Request context for that parent update (a deck's prewarm-after-commit flag). */
  parentContext?: Record<string, unknown>
}

type ReplaceResult = {
  versionId: number
  round: number
  /** The old Official, now the new version's source; null if the parent had none. */
  previousOfficial: number | null
  /** Every version this call stamped as replaced. */
  replaced: number[]
}

/** Payload merges a call's context into the shared request; later calls must not inherit it. */
async function withContext<T>(
  req: PayloadRequest,
  context: Record<string, unknown> | undefined,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run()
  } finally {
    const live = req.context as Record<string, unknown> | undefined
    for (const key of Object.keys(context ?? {})) delete live?.[key]
  }
}

export async function replaceSeries(
  req: PayloadRequest,
  series: VersionSeries,
  parentId: number,
  incoming: IncomingVersion,
): Promise<ReplaceResult> {
  const db = await txDb(req, { requireTransaction: true })
  await lockRows(req, series.table, [parentId])
  // Constants from the series, never caller data.
  const parentTable = sql.raw(`"${series.table}"`)
  const versionsTable = sql.raw(`"${series.versionsTable}"`)
  const parentColumn = sql.raw(`"${series.parentColumn}"`)
  const imported = sql.raw(series.importedSql)

  const [parent] = rowsOf(
    await db.execute(sql`
      SELECT "round", "official_version_id", "subject_grade_id" FROM ${parentTable}
      WHERE "id" = ${parentId}
    `),
  )
  if (!parent) throw new APIError(`This ${series.label} is no longer here.`, 404)
  const round = Number(parent.round ?? 1) + 1
  const previousOfficial = relId(parent.official_version_id)

  const created = await withContext(req, incoming.context, () =>
    req.payload.create({
      collection: series.versions,
      data: {
        ...incoming.data,
        [series.parentKey]: parentId,
        subjectGrade: relId(parent.subject_grade_id),
        round,
        semver: '1.0.0',
        sourceVersion: previousOfficial,
      } as never,
      ...(incoming.context ? { context: incoming.context } : {}),
      overrideAccess: true,
      req,
    }),
  )

  const replaced = rowsOf(
    await db.execute(sql`
      UPDATE ${versionsTable} SET "replaced_at" = now()
      WHERE ${parentColumn} = ${parentId} AND "round" < ${round} AND "replaced_at" IS NULL
        AND ${imported}
      RETURNING "id"
    `),
  ).map((row) => Number(row.id))
  await db.execute(sql`UPDATE ${parentTable} SET "round" = ${round} WHERE "id" = ${parentId}`)

  await withContext(req, incoming.parentContext, () =>
    req.payload.update({
      collection: series.parent,
      id: parentId,
      data: { ...incoming.parentData, officialVersion: created.id } as never,
      ...(incoming.parentContext ? { context: incoming.parentContext } : {}),
      overrideAccess: true,
      req,
    }),
  )
  return {
    versionId: Number(created.id),
    round,
    previousOfficial,
    replaced: replaced.sort((a, b) => a - b),
  }
}

/**
 * Set in `req.context` by the one path that may remove a replaced version: the archive's own delete
 * (`deleteReplaced`: Manage's Delete selected and Delete everything, and the year-old purge). Every other delete of a
 * replaced version is refused under the parent lock by `guardOfficialDeletion`.
 */
export const REPLACED_DELETE_CONTEXT = 'deletingReplacedVersions'

/**
 * Whether this version is replaced, read as the system. ⚑ Ask it UNDER THE PARENT'S ROW LOCK, right
 * before a trusted delete: `replaceSeries` stamps under that lock, so only a read made after taking it
 * sees a replace that committed while the caller waited (review of #795, R2). A read made before the
 * lock (an endpoint's opening authorization) may be stale.
 */
export async function isReplacedVersion(
  req: PayloadRequest,
  series: VersionSeries,
  versionId: number,
): Promise<boolean> {
  const version = (await req.payload.findByID({
    collection: series.versions,
    id: versionId,
    depth: 0,
    select: { replacedAt: true },
    overrideAccess: true,
    disableErrors: true,
    req,
  })) as { replacedAt?: string | null } | null
  return Boolean(version?.replacedAt)
}
