import { sql } from '@payloadcms/db-postgres'
import { pgTable, text } from 'drizzle-orm/pg-core'
import type { CollectionAfterChangeHook } from 'payload'

import { relId } from './relId'
import { txDb } from './txDb'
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
