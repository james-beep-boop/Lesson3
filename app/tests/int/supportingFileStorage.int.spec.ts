/**
 * The supporting files folder against a real database (issue 537): the app finds its files under the
 * storage key the database holds, not under its OID, and the migration that adds keys keeps a key the
 * database already has. The move from the old `<oid>` folder and the refusals are unit-tested
 * (`tests/unit/supportingFileStorage.spec.ts`); this suite never renames folders, because other suites
 * share the test database and its folder.
 */
import { basename, dirname } from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import { getPayload, type Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'

import config from '../../src/payload.config.js'
import { setSupportingFileDirectory } from '../../src/collections/SupportingFiles.js'
import { up } from '../../src/migrations/20261129_120000_supporting_files_storage.js'
import { drizzleOf, rowsOf } from '../helpers/db.js'

let payload: Payload
const staticDir = () => payload.collections['supporting-files'].config.upload?.staticDir
const storedKeys = async () =>
  rowsOf<{ storage_key: string }>(
    await drizzleOf(payload).execute(sql`SELECT storage_key::text FROM supporting_files_storage`),
  ).map((row) => row.storage_key)
const databaseOid = async () =>
  rowsOf<{ oid: string }>(
    await drizzleOf(payload).execute(
      sql`SELECT oid::text FROM pg_database WHERE datname = current_database()`,
    ),
  )[0]?.oid

beforeAll(async () => {
  payload = await getPayload({ config })
}, 60_000)

describe('the supporting files folder', () => {
  it("is the database's one storage key, not its OID", async () => {
    const keys = await storedKeys()
    expect(keys).toHaveLength(1)
    expect(basename(staticDir() ?? '')).toBe(keys[0])
    expect(basename(dirname(staticDir() ?? ''))).toBe('supporting-files')
    expect(basename(staticDir() ?? '')).not.toBe(await databaseOid())
  })

  it('stays the same when the app starts again', async () => {
    const before = staticDir()
    await setSupportingFileDirectory(payload)
    expect(staticDir()).toBe(before)
    expect(await storedKeys()).toHaveLength(1)
  })

  it('keeps its key when the migration runs over a database that already has one', async () => {
    const [key] = await storedKeys()
    await up({ db: drizzleOf(payload) } as Parameters<typeof up>[0])
    expect(await storedKeys()).toEqual([key])
  })
})
