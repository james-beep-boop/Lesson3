/**
 * Supporting files storage keys (issue 537, `lib/supportingFileStorage.ts`): which folder a
 * database's files are in, the one-time move from the recorded old `<oid>` folder, and the three
 * copies of the key table (the migration, restore-db.sh, the drizzle table for `push`) that must agree.
 */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PgDialect, getTableConfig } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  adoptLegacyFolder,
  isStorageKey,
  legacyMoveDone,
  settleLegacyFolder,
  storageFromRows,
  supportingFilesStorageTable,
  syncDirectory,
} from '@/lib/supportingFileStorage'

const KEY = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
const OTHER_KEY = '9b2d6c1e-0a4f-4e7b-8c3d-5f6a7b8c9d0e'
const OID = '16384'

describe('storageFromRows: the folder a database names', () => {
  it('returns the one key, and no old folder once it has been moved', () => {
    expect(storageFromRows([{ storage_key: KEY, legacy_folder: null }])).toEqual({
      key: KEY,
      legacyFolder: null,
    })
    expect(storageFromRows([{ storage_key: KEY }])).toEqual({ key: KEY, legacyFolder: null })
  })

  it('returns the old folder the migration recorded', () => {
    expect(storageFromRows([{ storage_key: KEY, legacy_folder: OID }])).toEqual({
      key: KEY,
      legacyFolder: OID,
    })
  })

  it('refuses a database with no key, and says to run the migrations', () => {
    expect(() => storageFromRows([])).toThrow(/Run the database migrations/)
  })

  it('refuses more than one key rather than pick a folder', () => {
    expect(() => storageFromRows([{ storage_key: KEY }, { storage_key: OTHER_KEY }])).toThrow(
      /no supporting files storage key/,
    )
  })

  it.each([
    ['an OID', OID],
    ['a path', '../etc'],
    ['an upper-case key', KEY.toUpperCase()],
    ['an empty value', ''],
    ['a missing value', null],
  ])('refuses %s as a key', (_label, value) => {
    expect(isStorageKey(value)).toBe(false)
    expect(() => storageFromRows([{ storage_key: value }])).toThrow(
      /no supporting files storage key/,
    )
  })

  it.each([
    ['a path', '../16384'],
    ['a key', KEY],
    ['an empty value', ''],
    ['a number, not text', 16384],
  ])('refuses %s as the old folder', (_label, value) => {
    expect(() => storageFromRows([{ storage_key: KEY, legacy_folder: value }])).toThrow(
      /Invalid old supporting files folder/,
    )
  })
})

describe('adoptLegacyFolder: the one-time move from the recorded supporting-files/<oid>', () => {
  let root: string
  const files = (folder: string) => readdir(join(root, folder))
  const write = async (folder: string, name: string, bytes: string) => {
    await mkdir(join(root, folder), { recursive: true })
    await writeFile(join(root, folder, name), bytes)
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'supporting-files-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('moves every file from the old folder to the key folder', async () => {
    await write(OID, 'a.pdf', 'first')
    await write(OID, 'b.png', 'second')
    expect(await adoptLegacyFolder(root, KEY, OID)).toBe('moved')
    expect((await files(KEY)).sort()).toEqual(['a.pdf', 'b.png'])
    expect(await readFile(join(root, KEY, 'b.png'), 'utf8')).toBe('second')
    expect(await readdir(root)).toEqual([KEY])
  })

  it('reports an earlier move as done, so running it again is safe', async () => {
    await write(OID, 'a.pdf', 'first')
    await adoptLegacyFolder(root, KEY, OID)
    expect(await adoptLegacyFolder(root, KEY, OID)).toBe('already-moved')
    expect(await files(KEY)).toEqual(['a.pdf'])
  })

  it('stays pending while neither folder exists, or before the root exists', async () => {
    expect(await adoptLegacyFolder(root, KEY, OID)).toBe('pending')
    expect(await adoptLegacyFolder(join(root, 'missing'), KEY, OID)).toBe('pending')
    expect(await readdir(root)).toEqual([])
  })

  it('keeps both folders untouched when the key folder already exists', async () => {
    await write(KEY, 'restored.pdf', 'from the backup')
    await write(OID, 'leftover.pdf', 'old layout')
    expect(await adoptLegacyFolder(root, KEY, OID)).toBe('both-kept')
    expect(await files(KEY)).toEqual(['restored.pdf'])
    expect(await files(OID)).toEqual(['leftover.pdf'])
  })

  it('moves the recorded folder, never one named by a later OID', async () => {
    // The database moved to a new cluster (new OID 16999) before the app first ran: its files are
    // still under the OID the migration recorded, and 16999 belongs to somebody else.
    await write(OID, 'mine.pdf', 'this database')
    await write('16999', 'other.pdf', 'another database')
    expect(await adoptLegacyFolder(root, KEY, OID)).toBe('moved')
    expect(await files(KEY)).toEqual(['mine.pdf'])
    expect(await files('16999')).toEqual(['other.pdf'])
  })

  it('clears the record only once the old folder is gone', () => {
    expect(legacyMoveDone('moved')).toBe(true)
    expect(legacyMoveDone('already-moved')).toBe(true)
    expect(legacyMoveDone('both-kept')).toBe(false)
    expect(legacyMoveDone('pending')).toBe(false)
  })

  it('refuses a folder name that is not a key or an OID', async () => {
    await expect(adoptLegacyFolder(root, '../escape', OID)).rejects.toThrow(/storage key/)
    await expect(adoptLegacyFolder(root, KEY, '../16384')).rejects.toThrow(/old supporting files/)
    await expect(adoptLegacyFolder(root, KEY, '')).rejects.toThrow(/old supporting files/)
  })

  it('fails loudly when the folder root cannot be read, not "nothing to move"', async () => {
    const notADirectory = join(root, 'file')
    await writeFile(notADirectory, 'not a directory')
    await expect(adoptLegacyFolder(notADirectory, KEY, OID)).rejects.toMatchObject({
      code: 'ENOTDIR',
    })
  })
})

describe('settleLegacyFolder: the record is cleared only once the move is on disk', () => {
  let root: string
  const failingSync = async () => {
    throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'supporting-files-'))
    await mkdir(join(root, OID))
    await writeFile(join(root, OID, 'a.pdf'), 'first')
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('syncs the parent folder, then clears the record', async () => {
    const order: string[] = []
    const sync = vi.fn(async (path: string) => {
      order.push(`sync ${path}`)
      await syncDirectory(path)
    })
    const clear = vi.fn(async () => order.push('clear'))
    expect(await settleLegacyFolder(root, KEY, OID, clear, sync)).toBe('moved')
    expect(order).toEqual([`sync ${root}`, 'clear'])
  })

  it('keeps the record when the sync fails; a retry syncs again before clearing it', async () => {
    const clear = vi.fn(async () => undefined)
    const attempt = settleLegacyFolder(root, KEY, OID, clear, failingSync)
    await expect(attempt).rejects.toThrow(/stays recorded/)
    expect(clear).not.toHaveBeenCalled()
    // The rename itself happened; the next start finds it done but still syncs before clearing.
    const sync = vi.fn(syncDirectory)
    expect(await settleLegacyFolder(root, KEY, OID, clear, sync)).toBe('already-moved')
    expect(sync).toHaveBeenCalledWith(root)
    expect(clear).toHaveBeenCalledOnce()
    expect(await readdir(join(root, KEY))).toEqual(['a.pdf'])
  })

  it('keeps the record when a retry that finds the folder already moved cannot sync', async () => {
    await settleLegacyFolder(root, KEY, OID, async () => undefined)
    const clear = vi.fn(async () => undefined)
    await expect(settleLegacyFolder(root, KEY, OID, clear, failingSync)).rejects.toMatchObject({
      cause: { code: 'EIO' },
    })
    expect(clear).not.toHaveBeenCalled()
  })

  it('neither syncs nor clears while the move is pending or both folders are kept', async () => {
    const sync = vi.fn(syncDirectory)
    const clear = vi.fn(async () => undefined)
    expect(await settleLegacyFolder(root, KEY, '16999', clear, sync)).toBe('pending')
    await mkdir(join(root, KEY))
    expect(await settleLegacyFolder(root, KEY, OID, clear, sync)).toBe('both-kept')
    expect(sync).not.toHaveBeenCalled()
    expect(clear).not.toHaveBeenCalled()
  })

  it('fails loudly when the folder to sync cannot be opened', async () => {
    await expect(syncDirectory(join(root, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('the key table: migration, restore-db.sh and the push table agree', () => {
  const APP_DIR = join(__dirname, '..', '..')
  const REPO_DIR = process.env.LESSON3_REPO_ROOT ?? join(APP_DIR, '..')
  const MIGRATION = '20261129_120000_supporting_files_storage'
  const ddl = (path: string) => {
    const source = readFileSync(path, 'utf8')
    const match = source.match(/CREATE TABLE IF NOT EXISTS "supporting_files_storage" \([^;]*\);/)
    if (!match) throw new Error(`no supporting_files_storage CREATE TABLE in ${path}`)
    return match[0].replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')')
  }
  const migrationDdl = ddl(join(APP_DIR, 'src', 'migrations', `${MIGRATION}.ts`))

  it('restore-db.sh creates the table exactly as the migration does', () => {
    expect(ddl(join(REPO_DIR, 'scripts', 'restore-db.sh'))).toBe(migrationDdl)
  })

  it('the push table has the same columns and check', () => {
    const config = getTableConfig(supportingFilesStorageTable)
    expect(config.name).toBe('supporting_files_storage')
    const columns = Object.fromEntries(
      config.columns.map((c) => [
        c.name,
        { type: c.getSQLType(), primary: c.primary, notNull: c.notNull, default: c.default },
      ]),
    )
    expect(columns).toEqual({
      id: { type: 'integer', primary: true, notNull: true, default: 1 },
      storage_key: { type: 'uuid', primary: false, notNull: true, default: undefined },
      legacy_folder: { type: 'text', primary: false, notNull: false, default: undefined },
    })
    expect(migrationDdl).toContain('"id" integer PRIMARY KEY DEFAULT 1 NOT NULL')
    expect(migrationDdl).toContain('"storage_key" uuid NOT NULL')
    expect(migrationDdl).toContain('"legacy_folder" text,')
    const checks = config.checks.map((c) => [c.name, new PgDialect().sqlToQuery(c.value).sql])
    expect(checks).toEqual([['supporting_files_storage_one_row', 'id = 1']])
    expect(migrationDdl).toContain('CONSTRAINT "supporting_files_storage_one_row" CHECK (id = 1)')
  })

  it('the schema snapshot records the table, so a generated migration leaves it', () => {
    const snapshot = JSON.parse(
      readFileSync(join(APP_DIR, 'src', 'migrations', `${MIGRATION}.json`), 'utf8'),
    )
    const table = snapshot.tables['public.supporting_files_storage']
    expect(Object.keys(table.columns)).toEqual(['id', 'storage_key', 'legacy_folder'])
    expect(table.columns.storage_key).toMatchObject({ type: 'uuid', notNull: true })
    expect(table.columns.legacy_folder).toMatchObject({ type: 'text', notNull: false })
    expect(table.checkConstraints.supporting_files_storage_one_row.value).toBe('id = 1')
  })

  it('the migration records the OID folder and keeps a key restore-db.sh already gave', () => {
    const source = readFileSync(join(APP_DIR, 'src', 'migrations', `${MIGRATION}.ts`), 'utf8')
    expect(source.replace(/\s+/g, ' ')).toContain(
      'SELECT 1, gen_random_uuid(), oid::text FROM pg_database WHERE datname = current_database() ON CONFLICT DO NOTHING',
    )
  })

  it('restore-db.sh records no old folder: it unpacks the files into the new key folder', () => {
    const source = readFileSync(join(REPO_DIR, 'scripts', 'restore-db.sh'), 'utf8')
    expect(source).toContain(
      'INSERT INTO supporting_files_storage (id, storage_key) VALUES (1, gen_random_uuid());',
    )
  })
})
