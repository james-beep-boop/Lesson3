/**
 * Issue 1165: the document IDs of contract 1.3.0 in the six Word files, with Lesson3's own credits.
 * Mark's sample unit (Essential Mathematics 1.2 Indices) carries an ID for each of them.
 */
import JSZip from 'jszip'
import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import sample from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { bundleToAresData } from '../../src/generator/adapter'
import { generateForVersion } from '../../src/generator/generateForVersion'
import { generateBundleDocx, type GeneratedDocx } from '../../src/generator/index'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { LessonBundleVersion } from '../../src/payload-types'

const { unitId, documents } = sample.META
const KINDS: Record<keyof GeneratedDocx, keyof typeof documents> = {
  lessonSequence: 'LessonSequence',
  finalExplanation: 'FinalExplanation',
  teacherKey: 'FinalExplanationTeacherKey',
  summaryTable: 'SummaryTable',
  compactTeacherGuide: 'CompactTeacherGuide',
  studentSummaryTable: 'StudentSummaryTable',
}
const TAGS = Object.keys(KINDS) as (keyof GeneratedDocx)[]

/** The stored sample, with its document IDs replaced. */
function version(ids: unknown): LessonBundleVersion {
  const stored = rawToBundle(structuredClone(sample)) as unknown as LessonBundleVersion
  return { ...stored, meta: { ...stored.meta, documents: ids as typeof documents } }
}

async function identityOf(docx: Buffer | null) {
  const zip = await JSZip.loadAsync(docx!)
  const custom = await zip.file('docProps/custom.xml')!.async('string')
  const core = await zip.file('docProps/core.xml')!.async('string')
  return {
    ...Object.fromEntries(
      [...custom.matchAll(/name="([^"]+)"[^>]*><vt:lpwstr>([^<]*)</g)].map(([, n, v]) => [n, v]),
    ),
    keywords: /<cp:keywords>([^<]*)</.exec(core)?.[1],
  }
}

/** Every part except the document properties, which hold the IDs. */
async function content(docx: Buffer | null) {
  const zip = await JSZip.loadAsync(docx!)
  const names = Object.keys(zip.files).filter((name) => !name.startsWith('docProps/'))
  return Object.fromEntries(
    await Promise.all(names.map(async (name) => [name, await zip.file(name)?.async('string')])),
  )
}

const expected = (tag: keyof GeneratedDocx) => ({
  documentId: documents[KINDS[tag]],
  kind: KINDS[tag],
  unitId,
  docPropsVersion: '1',
  keywords: `${documents[KINDS[tag]]} ${unitId}`,
})

it('puts the right IDs and Keywords in all six documents, and only there', async () => {
  const identified = await generateBundleDocx(bundleToAresData(version(documents)))
  const plain = await generateBundleDocx(bundleToAresData(version(undefined)))
  for (const tag of TAGS) {
    expect(await identityOf(identified[tag]), tag).toEqual(expected(tag))
    expect(await identityOf(plain[tag]), tag).toEqual({ keywords: undefined })
    expect(await content(identified[tag]), tag).toEqual(await content(plain[tag]))
  }
}, 60_000)

it('builds a document whose optional ID is missing without IDs, and keeps the others', async () => {
  // The contract requires only LessonSequence; Payload reads each missing ID back as null.
  const ids = Object.fromEntries(Object.keys(documents).map((kind) => [kind, null]))
  const out = await generateBundleDocx(
    bundleToAresData(version({ ...ids, LessonSequence: documents.LessonSequence })),
  )
  for (const tag of TAGS) {
    expect(await identityOf(out[tag]), tag).toEqual(
      tag === 'lessonSequence' ? expected(tag) : { keywords: undefined },
    )
  }
}, 60_000)

describe('the generator input', () => {
  it('has the unit, lesson and document IDs, and no row IDs', () => {
    const data = bundleToAresData(version({ ...documents, SummaryTable: null }))
    const { SummaryTable: _none, ...present } = documents
    expect(data.META).toMatchObject({ unitId, documents: present })
    expect((data.META as { documents: object }).documents).not.toHaveProperty('SummaryTable')
    expect(data.LESSONS).toMatchObject(sample.LESSONS.map(({ lessonId }) => ({ lessonId })))
    expect(JSON.stringify(data)).not.toContain('"id":')
  })

  it.each([
    ['no group', undefined],
    ['an empty group', {}],
    ['a group of nulls', { LessonSequence: null, SummaryTable: null }],
    ['a group of empty strings', { LessonSequence: '' }],
  ])('leaves the IDs out completely for %s', (_name, ids) => {
    const { META } = bundleToAresData(version(ids))
    expect(META).not.toHaveProperty('documents')
    expect(META).not.toHaveProperty('unitId')
  })
})

it('reads the stored document IDs, which an ordinary system read leaves out', async () => {
  const findByID = vi.fn(async ({ showHiddenFields }: { showHiddenFields?: boolean }) =>
    version(showHiddenFields ? documents : undefined),
  )
  const out = await generateForVersion({ findByID } as unknown as Payload, 7)
  expect(await identityOf(out.lessonSequence)).toEqual(expected('lessonSequence'))
}, 60_000)
