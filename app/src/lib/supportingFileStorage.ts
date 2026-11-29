/**
 * Where a database's supporting files and deck pictures live on disk:
 * `ARTIFACT_CACHE_DIR/supporting-files/<storage key>` (issue 537, 2026-11-29).
 *
 * The folder used to be named by the database's Postgres OID. A database keeps its OID when
 * restore-db.sh renames it, but gets a new one from any other move: a dump restored into a fresh
 * cluster (a second site), or a Postgres major upgrade done by dump and restore. The rows came back
 * and every file vanished from the app. The key is stored in the database itself, in the one-row
 * table `supporting_files_storage`, so `pg_dump` carries it wherever the rows go.
 *
 * ⚑ WHY ONE KEY PER DATABASE, AND WHAT KEEPS TWO DATABASES OUT OF ONE FOLDER. During a restore the
 * staged, live and previous databases sit side by side on one file volume, and an undo can put either
 * back, so each must keep its own bytes. A shared folder is not harmless: Payload deletes a file from
 * disk when its row is deleted, and restore-db.sh deletes a dropped database's folder, so one database
 * would silently destroy the other's files. Keys are random UUIDs, and only three things create one:
 *   1. the migration `20261129_120000_supporting_files_storage`, for the database it runs in;
 *   2. restore-db.sh, which gives EVERY database it restores a fresh key before it unpacks that
 *      backup's files into the key's folder. It never keeps the key the dump brought, because the
 *      dump came from a database that may still be beside it (the live one, during a restore);
 *   3. the first boot of a dev/test database built by `push`.
 * None of these copies a key to a second database on the same volume. Only a hand-made copy next to
 * the original can (`pg_restore` or `CREATE DATABASE … TEMPLATE` on the same server); docs/OPS.md says
 * to make such a copy with restore-db.sh instead, and restore-db.sh refuses to delete a folder that
 * another database on the server still names. A copy on ANOTHER server keeping the key is the point:
 * that is the data moving. Old folder names are OIDs (digits only) and keys are UUIDs, so the two
 * layouts never collide.
 */
import { rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { check, integer, pgTable, uuid } from 'drizzle-orm/pg-core'

/**
 * The table as drizzle sees it, so a dev/test `push` database creates and keeps it (the same reason
 * `rate_limit_counters` is registered in `payload.config.ts`). Columns and the check mirror the
 * migration, and restore-db.sh's copy of its DDL; `tests/unit/supportingFileStorage.spec.ts` checks the
 * three agree.
 */
export const supportingFilesStorageTable = pgTable(
  'supporting_files_storage',
  {
    id: integer('id').primaryKey().default(1),
    storage_key: uuid('storage_key').notNull(),
  },
  () => [check('supporting_files_storage_one_row', sql.raw('id = 1'))],
)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const isStorageKey = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value)

/** The key from `SELECT storage_key::text …`. Anything but exactly one valid key throws. */
export function storageKeyFromRows(rows: readonly Record<string, unknown>[]): string {
  const key = rows.length === 1 ? rows[0]?.storage_key : undefined
  if (isStorageKey(key)) return key
  throw new Error(
    'This database has no supporting files storage key, so its supporting files cannot be found. ' +
      'Run the database migrations (docker compose run --rm migrate), then start the app again.',
  )
}

export type LegacyFolderOutcome = 'moved' | 'none' | 'both-kept'

const exists = async (path: string) => {
  try {
    await stat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/**
 * The one-time move from the old layout: `<root>/<oid>` becomes `<root>/<key>`. Run at every start;
 * once the key's folder exists it does nothing, so a second run is safe.
 *
 * - `moved`: the OID folder was renamed. A rename within one directory moves every file at once, so a
 *   crash leaves either the old name or the new one, never half of each.
 * - `none`: nothing to move (a new database, an already moved one, or a second app process that lost
 *   the race to the first).
 * - `both-kept`: both folders exist. The key's folder wins and the OID folder is left untouched on
 *   disk, so no file is lost; the caller logs it. This happens when restore-db.sh unpacked a backup
 *   into the key's folder of a database whose OID matches a leftover folder.
 */
export async function adoptLegacyFolder(
  root: string,
  key: string,
  oid: string,
): Promise<LegacyFolderOutcome> {
  if (!isStorageKey(key)) throw new Error(`Invalid supporting files storage key: ${key}`)
  if (!/^[0-9]+$/.test(oid)) throw new Error(`Invalid database OID: ${oid}`)
  const target = join(root, key)
  const legacy = join(root, oid)
  if (await exists(target)) {
    const legacyToo = await exists(legacy)
    return legacyToo ? 'both-kept' : 'none'
  }
  try {
    await rename(legacy, target)
    return 'moved'
  } catch (error) {
    // No OID folder (or no root at all), or another process has just moved it.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'none'
    throw error
  }
}
