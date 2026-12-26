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

/** Wire on `afterChange` of plans and decks, the only writers of the Official pointer. */
export function recordOfficial(series: VersionSeries): CollectionAfterChangeHook {
  return async ({ data, doc, previousDoc, req }) => {
    const next = relId(data?.officialVersion)
    const previous = relId(previousDoc?.officialVersion)
    if (next === null || next === previous) return doc
    // The one it replaces too: clearing a copied school sets the pointer in SQL, past this hook.
    const ids = previous === null ? [next] : [next, previous]
    const rows = ids.map((id) => sql`(${`${series.versions}:${id}`})`)
    const db = await txDb(req)
    await db.execute(sql`
      INSERT INTO official_history (version) VALUES ${sql.join(rows, sql`, `)}
      ON CONFLICT DO NOTHING
    `)
    return doc
  }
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
