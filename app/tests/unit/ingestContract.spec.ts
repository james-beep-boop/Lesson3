import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'
import planFixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { parseLessonManifest } from '../../src/ingest/lessonManifest'

import {
  contractDrift,
  LEGACY_EXPORT_SCHEMA_VERSION,
  R2_SCHEMA_VERSION,
  SUPPORTED_SCHEMA_VERSIONS,
} from '../../src/ingest/contract'

/**
 * Audit F-C40-001: the gate tested declared keys with `in`, which also finds `Object.prototype`
 * members, so these names passed as declared and nothing beneath them was checked. Each must be
 * reported as an unexpected key at the root, inside META and inside a lesson object, like any other.
 */
const BUILT_IN_NAMES = ['constructor', 'toString', 'hasOwnProperty', 'valueOf']

describe('contractDrift — keys named after built-in object properties', () => {
  it.each(BUILT_IN_NAMES)('rejects %s at the root, inside META and inside a lesson', (name) => {
    const drift = contractDrift({
      [name]: { smuggled: [1, 2, 3] },
      META: { [name]: 'x' },
      LESSONS: [{ [name]: 'x' }],
    })
    expect(drift).toContain(`${name}: unexpected key`)
    expect(drift).toContain(`META.${name}: unexpected key`)
    expect(drift).toContain(`LESSONS[0].${name}: unexpected key`)
  })

  // ⚑ The required-key half of the same fix. No required key is a built-in name, so a case built
  // from built-in names passes under `in` as well (review 2026-10-25). What `in` actually got wrong
  // is an INHERITED key: it counts one as present. An object whose prototype carries META must still
  // report META missing — under `in` it did not.
  it('reports a required key as missing when it is only inherited, not own', () => {
    const inherited = Object.create({ META: {} }) as Record<string, unknown>
    expect(contractDrift(inherited)).toContain('META: required field missing')
  })
})

/**
 * One schema per contract revision (2026-11-26, ARES R1). The current schema is upstream's file, byte for
 * byte; the hand-rolled validator only understands a fixed keyword set, so a future upstream schema that
 * used another keyword (`minLength`, `oneOf`, …) would be silently unenforced. Both guards fail loudly.
 */
describe('contract revisions', () => {
  const ingest = new URL('../../src/ingest/', import.meta.url)
  const read = (name: string) => readFileSync(new URL(name, ingest))
  const SUPPORTED_KEYWORDS = new Set([
    '$schema',
    '$id',
    '$comment',
    '$defs',
    '$ref',
    'title',
    'description',
    'type',
    'required',
    'properties',
    'additionalProperties',
    'items',
    'minItems',
    'minimum',
    'enum',
    'pattern',
  ])
  const keywordsOf = (node: unknown, out = new Set<string>()): Set<string> => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return out
    for (const [key, value] of Object.entries(node)) {
      out.add(key)
      if (key === 'properties' || key === '$defs')
        for (const child of Object.values(value as object)) keywordsOf(child, out)
      else if (key !== 'enum' && key !== 'required') keywordsOf(value, out)
    }
    return out
  }

  it('accepts all three revisions, including in a lesson-set manifest', () => {
    expect(SUPPORTED_SCHEMA_VERSIONS).toEqual(['1.0.0', '1.1.0', '1.2.0'])
    expect(LEGACY_EXPORT_SCHEMA_VERSION).toBe('1.1.0')
    expect(R2_SCHEMA_VERSION).toBe('1.2.0')
    for (const schemaVersion of SUPPORTED_SCHEMA_VERSIONS) {
      const manifest = {
        format: 1,
        schemaVersion,
        release: { id: 'dec', date: '2026-12-04' },
        minProgram: '1.08',
        files: {},
      }
      expect(parseLessonManifest(JSON.stringify(manifest), '1.08')).toEqual(manifest)
    }
  })

  it.each([
    'ares-contract.schema.json',
    'ares-contract-1.0.0.schema.json',
    'ares-contract-1.1.0.schema.json',
  ])('%s uses only keywords the validator enforces', (name) => {
    const unknown = [...keywordsOf(JSON.parse(read(name).toString()))].filter(
      (k) => !SUPPORTED_KEYWORDS.has(k),
    )
    expect(unknown).toEqual([])
  })

  it('pins the frozen R1 schema and the byte-verbatim R2 schema recorded in provenance', () => {
    const record = readFileSync(
      new URL('../../src/generator/vendor/PROVENANCE.md', import.meta.url),
      'utf8',
    )
    const digest = createHash('sha256').update(read('ares-contract.schema.json')).digest('hex')
    expect(digest).toBe('b0a96f1cea6847c126dd4faba8a445138b19240aa6d7b5c929456792feefd9fe')
    expect(createHash('sha256').update(read('ares-contract-1.1.0.schema.json')).digest('hex')).toBe(
      '6a103c32ea4ef00dd919f73918e45cb0dbc7c597cb768f0a77d45ed93063e501',
    )
    expect(record).toContain(
      `| \`ingest/ares-contract.schema.json\` | \`ares-contract.schema.json\` | \`${digest}\` |`,
    )
  })
})

const legacy = { ...planFixture, FINAL_EXPLANATION: null }
const r2 = {
  ...legacy,
  schemaVersion: '1.2.0',
  META: { ...legacy.META, unitId: 'ARES-U-12345678' },
  LESSONS: legacy.LESSONS.map((row, index) => ({
    ...row,
    lessonId: `ARES-L-${String(index + 1).padStart(8, '0')}`,
  })),
}

it('validates the file against the revision it declares', () => {
  expect(contractDrift(legacy)).toEqual([])
  expect(contractDrift({ ...legacy, schemaVersion: '1.1.0' })).toEqual([])
  expect(contractDrift(r2)).toEqual([])
  expect(contractDrift({ ...legacy, schemaVersion: '1.2.0' })).toContain(
    'META.unitId: required field missing',
  )
  expect(contractDrift({ ...r2, schemaVersion: '1.1.0' })).toContain('META.unitId: unexpected key')
})

it.each(['ARES-L-1234567I', 'ARES-L-1234567O', ' ARES-L-12345678', 'ARES-U-12345678'])(
  'reports the lesson path for malformed ID %s',
  (lessonId) => {
    const LESSONS = [{ ...r2.LESSONS[0], lessonId }]
    expect(contractDrift({ ...r2, LESSONS })).toEqual([
      expect.stringContaining('LESSONS[0].lessonId:'),
    ])
  },
)

it('reports invalid unit IDs and both positions of a duplicate lesson ID', () => {
  const { lessonId, ...withoutId } = r2.LESSONS[0]
  const LESSONS = [r2.LESSONS[0], { ...r2.LESSONS[1], lessonId }, withoutId]
  expect(
    contractDrift({ ...r2, META: { ...r2.META, unitId: 'ARES-U-1234567U' }, LESSONS }),
  ).toEqual(
    expect.arrayContaining([
      expect.stringContaining('META.unitId:'),
      `LESSONS[1].lessonId: duplicate ${lessonId} (also in LESSONS[0])`,
      'LESSONS[2].lessonId: required field missing',
    ]),
  )
})
