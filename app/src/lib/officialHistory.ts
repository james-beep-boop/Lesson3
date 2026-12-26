import { sql } from '@payloadcms/db-postgres'
import { pgTable, text } from 'drizzle-orm/pg-core'
import type { CollectionAfterChangeHook, PayloadRequest } from 'payload'

import { relId } from './relId'
import { rowsOf, txDb } from './txDb'
import type { VersionSeries } from './versionSeries'

/**
 * Every version that has been the Official one, as `<collection>:<id>` (issue 1143). Recently deleted
 * shows it on a deleted version. Rows are only added: a version keeps its ID through a delete and a
 * restore, so its mark is still right afterwards.
 *
 * ⚑ An internal table, not a Payload field. Versions are immutable and saves copy their fields, and
 * a list on the parent would be written back from a stale read by any overlapping update.
 */
export const officialHistoryTable = pgTable('official_history', {
  version: text('version').primaryKey(),
})

/**
 * ⚑ Each Official version is also recorded under its parent, as `<parent>:<id>:<versions>:<id>` (issue 1299,
 * R1). The plain key says that a version was Official, and survives its purge. Only the parent key says
 * which lesson plan it was Official for, so a purged one can be found for that plan alone
 * (`purgedOfficialVersion`). A key with no parent key is from before this: nothing says which plan it was
 * Official for, so it counts for no plan (a known gap for a version purged before parent keys existed).
 */
const parentKey = (series: VersionSeries, parentId: number | string) =>
  `${series.parent}:${parentId}:`

/** Wire on `afterChange` of plans and decks, the only writers of the Official pointer. */
export function recordOfficial(series: VersionSeries): CollectionAfterChangeHook {
  return async ({ data, doc, previousDoc, req }) => {
    const next = relId(data?.officialVersion)
    const previous = relId(previousDoc?.officialVersion)
    if (next === null || next === previous) return doc
    // The one it replaces too: clearing a copied school sets the pointer in SQL, past this hook.
    const ids = previous === null ? [next] : [next, previous]
    const rows = ids.flatMap((id) => [
      sql`(${`${series.versions}:${id}`})`,
      sql`(${`${parentKey(series, doc.id)}${series.versions}:${id}`})`,
    ])
    const db = await txDb(req)
    await db.execute(sql`
      INSERT INTO official_history (version) VALUES ${sql.join(rows, sql`, `)}
      ON CONFLICT DO NOTHING
    `)
    return doc
  }
}

/**
 * Whether a version that was Official for this plan or presentation has been purged for good, so that
 * nothing still holds what it said (issue 1299, R1). Such a version could have been the one a PowerPoint
 * was built from, and `everOfficialIds` can no longer read it. A version still in Recently deleted is not
 * purged. It counts for this parent only when its parent key was recorded for it. A row with no parent key
 * (from before parent keys existed) counts for no plan: it would otherwise refuse notes on every plan.
 */
export async function purgedOfficialVersion(
  req: PayloadRequest,
  series: VersionSeries,
  parentId: number,
): Promise<boolean> {
  const db = await txDb(req)
  const rows = rowsOf(
    await db.execute(sql`
      SELECT 1 AS found FROM official_history h
      WHERE h.version LIKE ${`${series.versions}:%`}
        AND NOT EXISTS (
          SELECT 1 FROM ${sql.identifier(series.versionsTable)} v
          WHERE ${`${series.versions}:`}::text || v.id::text = h.version
        )
        AND NOT EXISTS (
          SELECT 1 FROM recently_deleted r
          WHERE r.kind = ${series.versions}
            AND r.snapshot -> ${series.versions}::text -> 0 ->> 'id'
              = substring(h.version FROM '[0-9]+$')
        )
        AND EXISTS (SELECT 1 FROM official_history m
          WHERE m.version = (${parentKey(series, parentId)}::text || h.version))
      LIMIT 1
    `),
  )
  return rows.length > 0
}

/**
 * The versions of one plan or presentation that are or have been its Official one, made at or before
 * `madeBy`. The present one is asked for by itself: clearing a copied school sets it past the hook above.
 */
export async function everOfficialIds(
  req: PayloadRequest,
  series: VersionSeries,
  parentId: number,
  madeBy: string,
): Promise<number[]> {
  const db = await txDb(req)
  return rowsOf(
    await db.execute(sql`
      SELECT v.id FROM ${sql.identifier(series.versionsTable)} v
      WHERE v.${sql.identifier(series.parentColumn)} = ${parentId}
        AND v.created_at <= ${madeBy}::timestamptz
        AND (
          EXISTS (SELECT 1 FROM official_history h
            WHERE h.version = ${`${series.versions}:`}::text || v.id)
          OR EXISTS (SELECT 1 FROM ${sql.identifier(series.table)} p WHERE p.official_version_id = v.id)
        )
    `),
  ).map(({ id }) => Number(id))
}
