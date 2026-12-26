/**
 * What a saved version changed (issue 1295), the parts that need no database: comparing two versions'
 * slides, finding the release a version is based on, and the backfill's slide fields. Saving, the
 * backfill's rows and the counts: `tests/int/mostEdited.int.spec.ts`.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { deckChange } from '../../src/decks/savedChange'
import { changedParts, findReleaseBase, type VersionLink } from '../../src/lib/savedChange'
import {
  backfillSavedChanges,
  SLIDE_FIELDS,
} from '../../src/migrations/20261226_163702_saved_version_changes'
import snapshot from '../../src/migrations/20261226_163702_saved_version_changes.json'

const slide = (title: string, more: object = {}) => ({ title, blocks: [{ text: 'a' }], ...more })
const slides = [slide('One'), slide('Two'), slide('Three')]

describe('the changed slides', () => {
  it('names the slide that differs, counting from 1', () => {
    expect(changedParts(slides, [slides[0], slide('Two, clearer'), slides[2]])).toEqual([2])
  })

  it('finds a change inside a list on a slide', () => {
    const changed = { ...slides[2], blocks: [{ text: 'b' }] }
    expect(changedParts(slides, [slides[0], slides[1], changed])).toEqual([3])
  })

  it('names none when nothing differs, whatever the row ids and the empty fields', () => {
    const stored = slides.map((row, index) => ({
      ...row,
      id: `row-${index}`,
      subtitle: null,
      check_for_understanding: false,
      timers: [],
      notes: { do: [], wait_time: '' },
    }))
    expect(changedParts(slides, stored)).toEqual([])
  })

  it('cannot tell when the number of slides differs', () => {
    expect(changedParts(slides, slides.slice(1))).toBeNull()
  })
})

const fingerprint = 'ares-content-v1:sha256:1'
type Version = VersionLink & { releaseFingerprint?: string; author?: number; semver?: string }

describe('the release a version is based on', () => {
  const imported: Version = { id: 1, releaseFingerprint: fingerprint, semver: '1.0.0' }
  const isImported = (version: Version) => !!version.releaseFingerprint
  const find = (stored: Version[], from: number) => {
    const versions = stored.map((version) => ({ uid: `uid-${version.id}`, ...version }))
    const read = vi.fn(async (id: number) => versions.find((version) => version.id === id) ?? null)
    const source = versions.find(({ id }) => id === from)!
    return { base: findReleaseBase(source, isImported, read, async () => versions), read }
  }

  it('follows the source versions back to the import', async () => {
    const versions = [imported, { id: 2, sourceVersion: 1 }, { id: 3, sourceVersion: 2 }]
    expect(await find(versions, 3).base).toBe(1)
    expect(await find(versions, 1).base).toBe(1)
  })

  it('stops at an import that was itself added to an older version', async () => {
    const versions = [
      imported,
      { id: 2, sourceVersion: 1, releaseFingerprint: fingerprint },
      { id: 3, sourceVersion: 2 },
    ]
    expect(await find(versions, 3).base).toBe(2)
  })

  it('takes the release a saved version already recorded, without reading further', async () => {
    const { base, read } = find([{ id: 5, sourceVersion: 4, releaseBase: 1 }], 5)
    expect(await base).toBe(1)
    expect(read).not.toHaveBeenCalled()
  })

  it('stands on the oldest version left when nothing older is known', async () => {
    const versions = [
      { id: 6, sourceVersion: null },
      { id: 7, sourceVersion: 6 },
    ]
    expect(await find(versions, 7).base).toBe(6)
  })

  // Deleting a version clears the link to it. The keys of its descendants still name every ancestor.
  describe('after a version between was deleted', () => {
    const second = 'ares-content-v1:sha256:2'

    it('finds the import by its fingerprint', async () => {
      const versions = [
        imported,
        { id: 3, sourceVersion: null, lineageKeys: [fingerprint, 'uid-2'] },
        { id: 4, sourceVersion: 3, lineageKeys: [fingerprint, 'uid-2', 'uid-3'] },
      ]
      expect(await find(versions, 3).base).toBe(1)
      expect(await find(versions, 4).base).toBe(1)
    })

    it('finds an import from before fingerprints by its uid', async () => {
      const versions = [
        { id: 1, semver: '1.0.0' },
        { id: 3, sourceVersion: null, lineageKeys: ['uid-1', 'uid-2'] },
      ]
      const old = (version: Version) => version.id === 1
      const rows = versions.map((version) => ({ uid: `uid-${version.id}`, ...version }))
      expect(
        await findReleaseBase(
          rows[1]!,
          old,
          async () => null,
          async () => rows,
        ),
      ).toBe(1)
    })

    it('takes the nearest of two imports', async () => {
      const versions = [
        imported,
        { id: 2, sourceVersion: 1, releaseFingerprint: second, lineageKeys: [fingerprint] },
        { id: 4, sourceVersion: null, lineageKeys: [fingerprint, second, 'uid-3'] },
      ]
      expect(await find(versions, 4).base).toBe(2)
    })

    it('keeps the edits of a deleted import together, and apart from another release', async () => {
      const versions: Version[] = [
        { id: 2, sourceVersion: null, lineageKeys: [fingerprint] },
        { id: 3, sourceVersion: null, lineageKeys: [fingerprint, 'uid-9'] },
        { id: 4, sourceVersion: 3, lineageKeys: [fingerprint, 'uid-9', 'uid-3'] },
        { id: 5, sourceVersion: null, lineageKeys: [fingerprint, second] },
      ]
      expect(await Promise.all([2, 3, 4, 5].map((id) => find(versions, id).base))).toEqual([
        2, 2, 2, 5,
      ])
      // Edits recorded while the import was still there keep its number.
      versions[0]!.releaseBase = 1
      expect(await find(versions, 4).base).toBe(1)
    })
  })
})

it('records that the slides could not be compared when their number changed', async () => {
  const source = { id: 1, releaseFingerprint: fingerprint, spec: { slides } }
  const read = async () => null
  const series = async () => []
  expect(await deckChange(source, { spec: { slides: slides.slice(1) } }, read, series)).toEqual({
    changedSlides: [],
    changeCountUnknown: true,
    releaseBase: 1,
  })
  expect(await deckChange(source, { spec: { slides } }, read, series)).toEqual({
    changedSlides: [],
    changeCountUnknown: false,
    releaseBase: 1,
  })
})

describe('the backfill', () => {
  it('fills versions a person saved, and nothing on an import', async () => {
    const dialect = new PgDialect()
    const writes: { sql: string; params: unknown[] }[] = []
    const row = { release_fingerprint: null, author_id: 9, deck_id: 1 }
    const rows = [
      {
        id: 1,
        uid: 'uid-1',
        deck_id: 1,
        source_version_id: null,
        author_id: null,
        semver: '1.0.0',
      },
      { ...row, id: 2, source_version_id: 1, semver: '1.0.1' },
      { ...row, id: 3, source_version_id: 2, semver: '1.0.2' },
      // A new ARES release added over the Official: it has a source, and is still not an edit.
      { ...row, id: 4, source_version_id: 1, semver: '2.0.0', release_fingerprint: fingerprint },
      // 1.0.3 was saved from 1.0.2's deleted sister, so its own link is gone. 1.0.4 came from it.
      { ...row, id: 5, source_version_id: null, semver: '1.0.3', lineage_keys: ['uid-1', 'gone'] },
      {
        ...row,
        id: 6,
        source_version_id: 5,
        semver: '1.0.4',
        lineage_keys: ['uid-1', 'gone', 'uid-5'],
      },
    ]
    const specs: Record<number, object[]> = {
      1: slides,
      2: [slides[0], slide('Two!'), slides[2]],
      3: [slide('One!'), slide('Two!'), slide('Three!')],
      4: [slide('New')],
      5: slides,
      6: [slide('One again'), slides[1]!, slides[2]!],
    }
    const info = vi.fn()
    await backfillSavedChanges({
      db: {
        execute: async (query: unknown) => {
          const { sql, params } = dialect.sqlToQuery(query as never)
          if (sql.includes('SELECT')) return { rows }
          writes.push({ sql, params })
          return { rows: [] }
        },
      },
      payload: {
        logger: { info },
        find: async ({ where }: { where: { id: { in: number[] } } }) => ({
          docs: [...new Set(where.id.in)].map((id) => ({ id, spec: { slides: specs[id] } })),
        }),
      },
    } as never)

    const updates = writes.filter(({ sql }) => sql.includes('UPDATE')).map(({ params }) => params)
    // The release, whether the slides could not be compared, and the version.
    expect(updates).toEqual([
      [1, false, 2],
      [1, false, 3],
      [1, false, 6],
    ])
    const inserts = writes.filter(({ sql }) => sql.includes('INSERT')).map(({ params }) => params)
    // The version, the slide, and its place in the list.
    expect(inserts).toEqual([
      [2, 2, 1],
      [3, 1, 1],
      [3, 3, 2],
      [6, 1, 1],
    ])
    expect(info).toHaveBeenCalledWith({ versions: 3 }, expect.any(String))
  })

  it('compares every slide field the database had at this migration', () => {
    const named = (select: object, path = ''): string[] =>
      Object.entries(select).flatMap(([name, value]) =>
        value === true ? [`${path}${name}`] : named(value as object, `${path}${name}_`),
      )
    const prefix = 'public.deck_versions_spec_slides'
    const stored = Object.entries(snapshot.tables)
      .filter(([table]) => table.startsWith(prefix))
      .flatMap(([table, { columns }]) =>
        Object.keys(columns)
          .filter((column) => !['_order', '_parent_id', 'id'].includes(column))
          .map((column) => `${table.slice(prefix.length)}_${column}`.slice(1)),
      )
    expect(stored.length).toBeGreaterThan(40)
    expect(named(SLIDE_FIELDS).sort()).toEqual(stored.sort())
  })
})
