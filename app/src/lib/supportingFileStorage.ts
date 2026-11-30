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
 *
 * ⚑ THE OLD FOLDER IS RECORDED, NEVER WORKED OUT AGAIN. The migration stores the database's OID at that
 * moment in `legacy_folder`: the folder its files are in until the app moves them. The app moves that
 * folder, then clears the column; until then backup-db.sh reads the files from it. Using the current OID
 * instead would be wrong after any move between the migration and the app's first start (a dump and
 * restore into a new cluster gives a new OID): the app would miss the files, or adopt another
 * database's leftover folder whose name happens to match the new OID. restore-db.sh, which unpacks
 * the files into the key's folder itself, leaves the column empty.
 */
import { open, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { check, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core'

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
    legacy_folder: text('legacy_folder'),
  },
  () => [check('supporting_files_storage_one_row', sql.raw('id = 1'))],
)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const isStorageKey = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value)

export const isLegacyFolder = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9]+$/.test(value)

export type SupportingFilesStorage = { key: string; legacyFolder: string | null }

/**
 * The row from `SELECT storage_key::text, legacy_folder …`. Anything but exactly one valid key,
 * with either no old folder or an OID-shaped one, throws.
 */
export function storageFromRows(rows: readonly Record<string, unknown>[]): SupportingFilesStorage {
  const row = rows.length === 1 ? rows[0] : undefined
  const key = row?.storage_key
  if (!isStorageKey(key)) {
    throw new Error(
      'This database has no supporting files storage key, so its supporting files cannot be ' +
        'found. Run the database migrations (docker compose run --rm migrate), then start the ' +
        'app again.',
    )
  }
  const legacy = row?.legacy_folder ?? null
  if (legacy === null) return { key, legacyFolder: null }
  if (!isLegacyFolder(legacy)) {
    throw new Error(
      `Invalid old supporting files folder recorded for this database: ${String(legacy)}`,
    )
  }
  return { key, legacyFolder: legacy }
}

/**
 * - `moved`: the old folder was renamed to the key's.
 * - `already-moved`: only the key's folder exists (a move finished before the record was cleared).
 * - `both-kept`: both exist; neither is touched.
 * - `pending`: neither exists yet (no file uploaded since the migration, or the volume is missing).
 */
export type LegacyFolderOutcome = 'moved' | 'already-moved' | 'both-kept' | 'pending'

/** Whether the old folder is gone for good, so its record can be cleared. */
export const legacyMoveDone = (outcome: LegacyFolderOutcome) =>
  outcome === 'moved' || outcome === 'already-moved'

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
 * The one-time move from the old layout: `<root>/<legacy>` becomes `<root>/<key>`, where `legacy`
 * is the folder the migration recorded. `settleLegacyFolder` clears the record once `legacyMoveDone`
 * and the rename is synced; until then this runs at every start, and a second run is safe. A rename within one directory moves every file at
 * once, so a crash leaves either the old name or the new one, never half of each.
 *
 * `both-kept` and `pending` keep the record: the key's folder wins in both, but clearing the record
 * then could strand files (a volume not mounted yet, or an old folder someone must look at).
 */
export async function adoptLegacyFolder(
  root: string,
  key: string,
  legacy: string,
): Promise<LegacyFolderOutcome> {
  if (!isStorageKey(key)) throw new Error(`Invalid supporting files storage key: ${key}`)
  if (!isLegacyFolder(legacy)) throw new Error(`Invalid old supporting files folder: ${legacy}`)
  const target = join(root, key)
  const legacyPath = join(root, legacy)
  if (await exists(target)) return (await exists(legacyPath)) ? 'both-kept' : 'already-moved'
  try {
    await rename(legacyPath, target)
    return 'moved'
  } catch (error) {
    // No old folder (or no root at all), or another process has just moved it.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return (await exists(target)) ? 'already-moved' : 'pending'
  }
}

/** fsync a directory, so a rename inside it survives a power cut (fsync(2): syncing a file does not). */
export async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/**
 * The start-up step: `adoptLegacyFolder`, then, once the old folder is gone, `clearRecord` (which sets
 * `legacy_folder` to NULL).
 *
 * ⚑ THE RENAME IS MADE DURABLE BEFORE THE RECORD IS CLEARED (review 2026-11-29). PostgreSQL's commit is
 * durable at once, but a rename lives in the parent directory, which the kernel may not have written
 * yet. After a power cut between the two the files would be back under the old name while the database,
 * the app and backup-db.sh looked only under the key. So the parent is fsynced first, on a retry that
 * finds the folder already renamed too (the earlier run may have died before its sync). If the sync
 * fails this throws and the record stays, so the next start checks the move again.
 */
export async function settleLegacyFolder(
  root: string,
  key: string,
  legacy: string,
  clearRecord: () => Promise<unknown>,
  syncDir: (path: string) => Promise<void> = syncDirectory,
): Promise<LegacyFolderOutcome> {
  const outcome = await adoptLegacyFolder(root, key, legacy)
  if (!legacyMoveDone(outcome)) return outcome
  try {
    await syncDir(root)
  } catch (error) {
    throw new Error(
      `Could not make the move of supporting-files/${legacy} to ${key} durable, so the old folder ` +
        'stays recorded and the move is checked again at the next start. Check the file volume.',
      { cause: error },
    )
  }
  await clearRecord()
  return outcome
}
