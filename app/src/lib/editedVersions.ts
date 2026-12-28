/**
 * The saved versions behind one Most edited row, one page at a time, as the reader (issue 1362).
 *
 * ⚑ RAW SQL, AND WHY (the Payload-first rule's named gap). Payload's Postgres read of a version
 * collection assembles each version's whole content whatever `select` asks for
 * (`lib/cleanupVersionRows.ts` has the numbers), so the page's few columns are read in SQL.
 *
 * ⚑ THE ACCESS RULE IS NOT COPIED INTO THAT SQL. The collection's own read rule (`versionReadAccess`)
 * first picks the ids this reader may open, through the database adapter's `findDistinct`, which turns
 * the rule into the same WHERE as `payload.find` but selects the id column only. (`payload.findDistinct`
 * refuses the field `id`.) Only those ids are then counted, sorted and cut into pages, so a hidden
 * version changes neither the total nor where a page ends.
 */
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'

import type { User } from '../payload-types'
import { numberOrNull, onePage, pageOf, textOrNull } from './countedLists'
import type { PostTag } from './discussionText'
import { poolDb, rowsOf, sqlIdList } from './txDb'
import { versionReadAccess } from './versionReadAccess'
import type { VersionSeries } from './versionSeries'

interface EditedVersion {
  id: number
  semver: string
  /** Null when the account was deleted. */
  author: { id: number; name: string | null } | null
  /** When it was saved, in milliseconds. */
  savedAt: number
  tags: PostTag[]
  note: string | null
}

/** Those of the versions `ids` that `user` may open. */
async function readableIds(
  payload: Payload,
  user: User,
  series: VersionSeries,
  ids: number[],
): Promise<number[]> {
  const req = await createLocalReq({ user }, payload)
  const access = await versionReadAccess(series)({ req })
  if (access === false || ids.length === 0) return []
  const { values } = await payload.db.findDistinct({
    collection: series.versions,
    field: 'id',
    where: { and: [{ id: { in: ids } }, ...(access === true ? [] : [access])] },
    req,
  })
  return values.map(({ id }) => Number(id))
}

/**
 * Page `asked` of the versions `ids` that `user` may open, newest first, and the higher id first when
 * two were saved at the same moment. A page past the end is the last one.
 */
export async function readEditedVersions(
  payload: Payload,
  user: User,
  series: VersionSeries,
  ids: number[],
  asked: number,
): Promise<{ versions: EditedVersion[]; page: number; totalPages: number; total: number }> {
  const readable = await readableIds(payload, user, series, ids)
  if (readable.length === 0) return { versions: [], ...pageOf([], asked) }
  const rows = rowsOf(
    await poolDb(payload).execute(sql`
      WITH "listed" AS (
        SELECT v."id", v."semver", v."author_id", v."created_at", v."change_note"
          FROM ${sql.identifier(series.versionsTable)} v
         WHERE v."id" IN (${sqlIdList(readable)})
      )
      SELECT k."id", k."semver", k."author_id", u."name" AS "author_name", k."change_note",
             extract(epoch FROM k."created_at") * 1000 AS "saved_ms",
             ARRAY(SELECT g."value"::text FROM ${sql.identifier(`${series.versionsTable}_change_tags`)} g
                    WHERE g."parent_id" = k."id" ORDER BY g."order") AS "tags",
             count(*) OVER () AS "total"
        FROM "listed" k
        LEFT JOIN "users" u ON u."id" = k."author_id"
       ORDER BY k."created_at" DESC, k."id" DESC
       ${onePage(asked)}`),
  )
  return {
    versions: rows.map((row) => {
      const author = numberOrNull(row.author_id)
      return {
        id: Number(row.id),
        semver: String(row.semver),
        author: author == null ? null : { id: author, name: textOrNull(row.author_name) },
        savedAt: Number(row.saved_ms),
        tags: row.tags as PostTag[],
        note: textOrNull(row.change_note),
      }
    }),
    ...pageOf(rows, asked),
  }
}
