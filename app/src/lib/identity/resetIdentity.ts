/**
 * Make a COPIED database another school (2026-10-29; `docs/archive/PLAN-worldwide-ids-part2-2026-10-29.md` §D).
 *
 * A prepared database copied to a second machine would otherwise give two schools the same people,
 * lesson plans, versions, messages and posts. In one transaction this clears deleted staff
 * names and Classroom Navigator's school key, and replaces:
 *   - the Installation ID, and every `originInstallation` with it;
 *   - every shared collection's `uid` (see collectionClasses.ts);
 *   - every worldwide ancestry key, mapped ONCE per distinct old key so a fork or Combine after the
 *     reset still finds its ancestors: a UUID key gets one fresh UUID wherever it appears — the version
 *     row's new `uid` when the row still exists, the same value for an ancestor with no row left;
 *     `local:<old>:<n>` becomes `local:<new>:<n>`; a release fingerprint is unchanged (it names the
 *     content, which both machines really do hold).
 *
 * ⚑ SOLE WRITER. The CLI refuses while other clients are connected: the app and its jobs must be
 * stopped first. The script names its own connections (`application_name`) so they are not counted.
 * The copied-server screen uses the same rewrite inside its write locks while the app is gated.
 *
 * Never after restoring a school's own backup: that must keep its identity (docs/OPS.md).
 */
import { randomUUID } from 'node:crypto'

import { sql } from '@payloadcms/db-postgres'
import {
  commitTransaction,
  createLocalReq,
  initTransaction,
  killTransaction,
  type Payload,
  type PayloadRequest,
} from 'payload'

import { readInstallationId } from './installationId'
import { collectionClasses } from './collectionClasses'
import { poolDb, rowsOf, txDb, type DrizzleHandle as Handle } from '../txDb'

export const RESET_APPLICATION_NAME = 'lesson3-identity-reset'

const UUID_KEY = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'

// Payload's PostgreSQL adapter uses snake_case names for these slugs and fields.
const sharedTables = Object.entries(collectionClasses).flatMap(([slug, classification]) =>
  classification.kind === 'shared' ? [{ ...classification, table: slug.replaceAll('-', '_') }] : [],
)
const versionTables = sharedTables.flatMap((entry) =>
  'parentKeys' in entry
    ? [
        {
          table: entry.table,
          lineageTable: `${entry.table}_texts`,
          parentColumns: entry.parentKeys.map((key) =>
            key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
          ),
        },
      ]
    : [],
)

const lineagePath = 'lineageKeys'
const ancestryQueries = versionTables.flatMap(({ table, lineageTable, parentColumns }) => [
  ...parentColumns.map(
    (column) => sql`SELECT ${sql.identifier(column)} AS k FROM ${sql.identifier(table)}`,
  ),
  sql`SELECT text AS k FROM ${sql.identifier(lineageTable)} WHERE path = ${lineagePath}`,
])
const resettableKeys = sql`k ~ ${UUID_KEY} OR k LIKE 'local:%'`

interface IdentityResetReport {
  previous: string | null
  current: string | null
  /** Other clients connected to the database; any at all blocks `apply`. */
  otherClients: number
  /** Rows (or distinct ancestry keys) that get new values. */
  counts: Record<string, number>
}

const count = async (db: Handle, query: ReturnType<typeof sql>): Promise<number> =>
  Number(rowsOf(await db.execute(query))[0]?.n ?? 0)

async function countOtherClients(db: Handle): Promise<number> {
  return count(
    db,
    sql`SELECT count(*) AS n FROM pg_stat_activity
        WHERE datname = current_database() AND backend_type = 'client backend'
          AND pid <> pg_backend_pid() AND application_name <> ${RESET_APPLICATION_NAME}`,
  )
}

async function countChanges(db: Handle): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const { table } of sharedTables) {
    counts[table] = await count(db, sql`SELECT count(*) AS n FROM ${sql.identifier(table)}`)
  }
  counts.ancestryKeys = await count(
    db,
    sql`SELECT count(DISTINCT k) AS n FROM (
          ${sql.join(ancestryQueries, sql` UNION ALL `)}
        ) keys WHERE ${resettableKeys}`,
  )
  return counts
}

async function rewrite(db: Handle, current: string): Promise<void> {
  // node-postgres sends a parameterised query as ONE statement, so each runs on its own.
  // One mapping per distinct key, including ancestors whose rows are gone.
  await db.execute(
    sql`CREATE TEMP TABLE identity_reset_map (old text PRIMARY KEY, new text NOT NULL) ON COMMIT DROP`,
  )
  const versionUidQueries = versionTables.map(
    ({ table }) => sql`SELECT uid AS k FROM ${sql.identifier(table)}`,
  )
  await db.execute(sql`
    INSERT INTO identity_reset_map (old, new)
    SELECT k, CASE WHEN k LIKE 'local:%'
      THEN regexp_replace(k, '^local:[^:]+:', ${`local:${current}:`})
      ELSE gen_random_uuid()::text END
    FROM (
      ${sql.join([...versionUidQueries, ...ancestryQueries], sql` UNION `)}
    ) keys WHERE ${resettableKeys}`)
  for (const { table, lineageTable, parentColumns } of versionTables) {
    for (const column of ['uid', ...parentColumns]) {
      const col = sql.identifier(column)
      await db.execute(sql`UPDATE ${sql.identifier(table)} v SET ${col} = m.new
                    FROM identity_reset_map m WHERE m.old = v.${col}`)
    }
    await db.execute(sql`UPDATE ${sql.identifier(lineageTable)} t SET text = m.new
                  FROM identity_reset_map m WHERE t.path = ${lineagePath} AND m.old = t.text`)
  }
  for (const entry of sharedTables) {
    const table = sql.identifier(entry.table)
    if (!('parentKeys' in entry)) {
      await db.execute(sql`UPDATE ${table} SET uid = gen_random_uuid()::text`)
    }
    if (entry.origin) {
      await db.execute(sql`UPDATE ${table} SET origin_installation = ${current}`)
    }
  }
  await db.execute(sql`DELETE FROM deleted_staff`)
  // The first school's Classroom Navigator key must not open this one (issue 1090).
  await db.execute(sql`DELETE FROM classroom_keys`)
  await db.execute(sql`UPDATE system_settings SET installation_id = ${current}`)
}

/** The caller must hold an exclusive write window through the identity change and commit. */
export async function remintInstallationIdentity(req: PayloadRequest): Promise<string> {
  const current = randomUUID()
  await rewrite(await txDb(req, { requireTransaction: true }), current)
  return current
}

/**
 * Report what a reset would change and, with `apply`, do it. `requireSoleClient: false` exists for
 * the integration tests, whose own connection pool is the "other client"; the script never passes it.
 */
export async function resetInstallationIdentity(
  payload: Payload,
  options: { apply: boolean; requireSoleClient?: boolean },
): Promise<IdentityResetReport> {
  const previous = await readInstallationId(payload)
  const otherClients = await countOtherClients(poolDb(payload))
  const counts = await countChanges(poolDb(payload))
  if (!options.apply) return { previous, current: previous, otherClients, counts }
  if (options.requireSoleClient !== false && otherClients > 0) {
    throw new Error(
      `${otherClients} other connection(s) to the database are open. Stop the app first ` +
        '(docker compose stop app), wait for any backup to finish, and run this again.',
    )
  }
  const req = await createLocalReq({}, payload)
  const shouldCommit = await initTransaction(req)
  try {
    const current = await remintInstallationIdentity(req)
    if (shouldCommit) await commitTransaction(req)
    return { previous, current, otherClients, counts }
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}
