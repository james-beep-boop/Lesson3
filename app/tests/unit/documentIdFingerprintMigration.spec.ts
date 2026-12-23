/**
 * Issue 1177: the migration that recomputes fingerprints which had document IDs hashed in. Its pinned
 * `select` must name every content field: one left out would silently store a wrong fingerprint. The
 * SQL itself runs against Postgres in `tests/int/documentIdUpload.int.spec.ts`.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it, vi } from 'vitest'

import sample from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { validatePlanContent } from '../../src/ingest'
import { releaseFingerprint } from '../../src/lib/identity/releaseFingerprint'
import { up } from '../../src/migrations/20261223_181000_document_id_fingerprints'

type Select = { [key: string]: true | Select }

/** What Payload returns for `select`: `true` is the whole field, an object goes one level down. */
const pick = (value: unknown, select: true | Select): unknown => {
  if (select === true) return value
  if (Array.isArray(value)) return value.map((row) => pick(row, select))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => select[key])
      .map(([key, child]) => [key, pick(child, select[key])]),
  )
}

function run(versionIds: number[], held: (old: string) => object[] = () => []) {
  const dialect = new PgDialect()
  const writes: { sql: string; params: unknown[] }[] = []
  const old = `ares-content-v1:sha256:${'e'.repeat(64)}`
  const stored = { ...validatePlanContent(sample), releaseFingerprint: old }
  const find = vi.fn(async ({ select }: { select: Select }) => ({
    docs: versionIds.map((id) => ({ id, ...(pick(stored, select) as object) })),
  }))
  const execute = async (query: unknown) => {
    const { sql, params } = dialect.sqlToQuery(query as never)
    if (/^\s*UPDATE/.test(sql)) writes.push({ sql, params })
    if (sql.includes('WITH ORDINALITY')) return { rows: held(old) }
    return { rows: sql.includes('FOR UPDATE') ? versionIds.map((id) => ({ id })) : [] }
  }
  const done = up({
    db: { execute },
    payload: { find, logger: { info: vi.fn() } },
  } as never)
  return { done, find, writes, old, expected: releaseFingerprint(stored) }
}

it('recomputes the fingerprint from every content field of the stored version', async () => {
  const { done, writes, old, expected } = run([5])
  await done
  expect(writes[0].sql).toContain('SET release_fingerprint')
  expect(writes[0].params).toEqual([expected, 5])
  // Then the copies of the old fingerprint: two parent keys and the lineage keys.
  expect(writes.slice(1).map(({ params }) => params.slice(0, 2))).toEqual([
    [expected, old],
    [expected, old],
    [expected, old],
  ])
})

it('writes only the fields of a held version that repeat an old fingerprint', async () => {
  const other = `ares-content-v1:sha256:${'d'.repeat(64)}`
  const { done, writes, old, expected } = run([5], (before) => [
    {
      id: 'held',
      place: '2',
      keys: {
        releaseFingerprint: null,
        sourceVersionKey: before,
        mergedFromKey: other,
        lineageKeys: [other, before],
      },
    },
    { id: 'unrelated', place: '1', keys: { releaseFingerprint: other, lineageKeys: null } },
  ])
  await done
  const held = writes.filter(({ sql }) => sql.includes('recently_deleted'))
  expect(held.map(({ params }) => params)).toEqual([
    ['1', 'sourceVersionKey', JSON.stringify(expected), 'held'],
    ['1', 'lineageKeys', JSON.stringify([other, expected]), 'held'],
  ])
  expect(JSON.stringify(held)).not.toContain(old)
})

it('reads no content when nothing has document IDs, as on a new server', async () => {
  const { done, find, writes } = run([])
  await done
  expect(find).not.toHaveBeenCalled()
  expect(writes).toEqual([])
})
