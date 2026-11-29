/**
 * Supporting files storage keys (issue 537, `lib/supportingFileStorage.ts`): which folder a
 * database's files are in, the one-time move from the old `<oid>` folder, and the three copies of
 * the key table (the migration, restore-db.sh, the drizzle table for `push`) that must agree.
 */
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PgDialect, getTableConfig } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  adoptLegacyFolder,
  isStorageKey,
  storageKeyFromRows,
  supportingFilesStorageTable,
} from '@/lib/supportingFileStorage'

const KEY = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
const OTHER_KEY = '9b2d6c1e-0a4f-4e7b-8c3d-5f6a7b8c9d0e'
const OID = '16384'

describe('storageKeyFromRows: the folder a database names', () => {
  it('returns the one key', () => {
    expect(storageKeyFromRows([{ storage_key: KEY }])).toBe(KEY)
  })

  it('refuses a database with no key, and says to run the migrations', () => {
    expect(() => storageKeyFromRows([])).toThrow(/Run the database migrations/)
  })

  it('refuses more than one key rather than pick a folder', () => {
    expect(() => storageKeyFromRows([{ storage_key: KEY }, { storage_key: OTHER_KEY }])).toThrow(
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
    expect(() => storageKeyFromRows([{ storage_key: value }])).toThrow(
      /no supporting files storage key/,
    )
  })
})

describe('adoptLegacyFolder: the one-time move from supporting-files/<oid>', () => {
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

  it('moves every file from the OID folder to the key folder', async () => {
    await write(OID, 'a.pdf', 'first')
    await write(OID, 'b.png', 'second')
    expect(await adoptLegacyFolder(root, KEY, OID)).toBe('moved')
    expect((await files(KEY)).sort()).toEqual(['a.pdf', 'b.png'])
    expect(await readFile(join(root, KEY, 'b.png'), 'utf8')).toBe('second')
    expect(await readdir(root)).toEqual([KEY])
  })

  it('does nothing on the next start, so running it again is safe', async () => {
    await write(OID, 'a.pdf', 'first')
    await adoptLegacyFolder(root, KEY, OID)
    expect(await adoptLegacyFolder(root, KEY, OID)).toBe('none')
    expect(await files(KEY)).toEqual(['a.pdf'])
  })

  it('has nothing to move for a new database, or before the folder root exists', async () => {
    expect(await adoptLegacyFolder(root, KEY, OID)).toBe('none')
    expect(await adoptLegacyFolder(join(root, 'missing'), KEY, OID)).toBe('none')
    expect(await readdir(root)).toEqual([])
  })

  it('keeps both folders untouched when the key folder already exists', async () => {
    await write(KEY, 'restored.pdf', 'from the backup')
    await write(OID, 'leftover.pdf', 'old layout')
    expect(await adoptLegacyFolder(root, KEY, OID)).toBe('both-kept')
    expect(await files(KEY)).toEqual(['restored.pdf'])
    expect(await files(OID)).toEqual(['leftover.pdf'])
  })

  it("leaves another database's OID folder alone", async () => {
    await write('16999', 'other.pdf', 'another database')
    expect(await adoptLegacyFolder(root, KEY, OID)).toBe('none')
    expect(await files('16999')).toEqual(['other.pdf'])
  })

  it('refuses a folder name that is not a key or an OID', async () => {
    await expect(adoptLegacyFolder(root, '../escape', OID)).rejects.toThrow(/storage key/)
    await expect(adoptLegacyFolder(root, KEY, '../16384')).rejects.toThrow(/OID/)
    await expect(adoptLegacyFolder(root, KEY, '')).rejects.toThrow(/OID/)
  })

  it('fails loudly when the folder root cannot be read, not "nothing to move"', async () => {
    const notADirectory = join(root, 'file')
    await writeFile(notADirectory, 'not a directory')
    await expect(adoptLegacyFolder(notADirectory, KEY, OID)).rejects.toMatchObject({
      code: 'ENOTDIR',
    })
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
    })
    expect(migrationDdl).toContain('"id" integer PRIMARY KEY DEFAULT 1 NOT NULL')
    expect(migrationDdl).toContain('"storage_key" uuid NOT NULL')
    const checks = config.checks.map((c) => [c.name, new PgDialect().sqlToQuery(c.value).sql])
    expect(checks).toEqual([['supporting_files_storage_one_row', 'id = 1']])
    expect(migrationDdl).toContain('CONSTRAINT "supporting_files_storage_one_row" CHECK (id = 1)')
  })

  it('the schema snapshot records the table, so a generated migration leaves it', () => {
    const snapshot = JSON.parse(
      readFileSync(join(APP_DIR, 'src', 'migrations', `${MIGRATION}.json`), 'utf8'),
    )
    const table = snapshot.tables['public.supporting_files_storage']
    expect(Object.keys(table.columns)).toEqual(['id', 'storage_key'])
    expect(table.columns.storage_key).toMatchObject({ type: 'uuid', notNull: true })
    expect(table.checkConstraints.supporting_files_storage_one_row.value).toBe('id = 1')
  })

  it('the migration keeps a key restore-db.sh already gave the database', () => {
    const source = readFileSync(join(APP_DIR, 'src', 'migrations', `${MIGRATION}.ts`), 'utf8')
    expect(source).toMatch(/VALUES \(1, gen_random_uuid\(\)\) ON CONFLICT DO NOTHING/)
  })
})
