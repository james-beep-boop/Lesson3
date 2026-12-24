import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'
import planFixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import r3 from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { parseLessonManifest } from '../../src/ingest/lessonManifest'
import { validatePlanContent } from '../../src/ingest/prepare'

import {
  contractDrift,
  LEGACY_EXPORT_SCHEMA_VERSION,
  R2_SCHEMA_VERSION,
  R3_SCHEMA_VERSION,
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

  it('accepts all four revisions, including in a lesson-set manifest', () => {
    expect(SUPPORTED_SCHEMA_VERSIONS).toEqual(['1.0.0', '1.1.0', '1.2.0', '1.3.0'])
    expect(LEGACY_EXPORT_SCHEMA_VERSION).toBe('1.1.0')
    expect(R2_SCHEMA_VERSION).toBe('1.2.0')
    expect(R3_SCHEMA_VERSION).toBe('1.3.0')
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
    'ares-contract-1.2.0.schema.json',
  ])('%s uses only keywords the validator enforces', (name) => {
    const unknown = [...keywordsOf(JSON.parse(read(name).toString()))].filter(
      (k) => !SUPPORTED_KEYWORDS.has(k),
    )
    expect(unknown).toEqual([])
  })

  it('pins the frozen R1 and R2 schemas and the byte-verbatim R3 schema and sample', () => {
    const record = readFileSync(
      new URL('../../src/generator/vendor/PROVENANCE.md', import.meta.url),
      'utf8',
    )
    const digest = createHash('sha256')
      .update(read('ares-contract-1.2.0.schema.json'))
      .digest('hex')
    expect(digest).toBe('b0a96f1cea6847c126dd4faba8a445138b19240aa6d7b5c929456792feefd9fe')
    expect(createHash('sha256').update(read('ares-contract-1.1.0.schema.json')).digest('hex')).toBe(
      '6a103c32ea4ef00dd919f73918e45cb0dbc7c597cb768f0a77d45ed93063e501',
    )
    expect(record).toContain(
      `| \`ingest/ares-contract.schema.json\` | \`ares-contract.schema.json\` | \`${digest}\` |`,
    )
    expect(createHash('sha256').update(read('ares-contract.schema.json')).digest('hex')).toBe(
      '8591a95b50c3df78410b83f97d292b69c795c9d2b951002ef81ba396775b9902',
    )
    const sample = readFileSync(
      new URL('../fixtures/Codex_Essential_Mathematics_Indices_data.json', import.meta.url),
    )
    expect(createHash('sha256').update(sample).digest('hex')).toBe(
      '3fea167dcb46b77d84e5d3477cdcc30f8c1df1ed700e53edfd7d6635ed09acef',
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

it('accepts the upstream R3 sample through upload validation', () => {
  expect(validatePlanContent(r3).meta).toEqual(r3.META)
  const documents = { LessonSequence: r3.META.documents.LessonSequence }
  expect(contractDrift({ ...r3, META: { ...r3.META, documents } })).toEqual([])
  expect(contractDrift({ ...r3, schemaVersion: R2_SCHEMA_VERSION })).toContain(
    'META.documents: unexpected key',
  )
})

it.each([
  [{}, 'META.documents.LessonSequence: required field missing'],
  [{ ...r3.META.documents, Other: 'ARES-D-12345678' }, 'META.documents.Other: unexpected key'],
  [{ ...r3.META.documents, LessonSequence: 'ARES-U-12345678' }, 'META.documents.LessonSequence:'],
  [{ ...r3.META.documents, SummaryTable: 'ARES-D-1234567I' }, 'META.documents.SummaryTable:'],
] as const)('refuses invalid R3 documents with a field-specific message', (documents, message) => {
  expect(() => validatePlanContent({ ...r3, META: { ...r3.META, documents } })).toThrow(message)
})

it('still refuses repeated lesson IDs in R3', () => {
  const [lesson, ...rest] = r3.LESSONS
  expect(contractDrift({ ...r3, LESSONS: [lesson, lesson, ...rest] })).toEqual([
    `LESSONS[1].lessonId: duplicate ${lesson.lessonId} (also in LESSONS[0])`,
  ])
})

describe('R3 document IDs must be unique within a file (issue 1176)', () => {
  const withDocuments = (documents: Record<string, string>) => ({
    ...r3,
    META: { ...r3.META, documents },
  })

  it('refuses two documents sharing one ID, and the sample itself still passes', () => {
    const { LessonSequence } = r3.META.documents
    const id = LessonSequence
    const documents = { ...r3.META.documents, FinalExplanationTeacherKey: id }
    expect(contractDrift(r3)).toEqual([])
    expect(contractDrift(withDocuments(documents))).toEqual([
      `META.documents.FinalExplanationTeacherKey: duplicate ${id} (also META.documents.LessonSequence)`,
    ])
    expect(() => validatePlanContent(withDocuments(documents))).toThrow(
      `META.documents.FinalExplanationTeacherKey: duplicate ${id} (also META.documents.LessonSequence)`,
    )
  })

  it.each([
    ['the unit ID', r3.META.unitId, 'META.unitId'],
    ['a lesson ID', r3.LESSONS[1].lessonId, 'LESSONS[1].lessonId'],
  ])('refuses a document ID equal to %s', (_, id, where) => {
    // The ID also fails the document pattern (its prefix is not ARES-D-), so the schema reports it too.
    expect(contractDrift(withDocuments({ ...r3.META.documents, SummaryTable: id }))).toContain(
      `META.documents.SummaryTable: duplicate ${id} (also ${where})`,
    )
  })

  it('leaves a 1.2.0 file with the same repeated IDs to the schema alone', () => {
    const repeated = { ...r2, META: { ...r2.META, documents: { LessonSequence: r2.META.unitId } } }
    expect(contractDrift(repeated)).toEqual(['META.documents: unexpected key'])
  })
})
