/**
 * Issue 1177: document IDs are identity, not content. Which uploads are recognised as a saved release,
 * which of them add their document IDs to it, and which are refused. The writes themselves are pinned
 * in `tests/int/documentIdUpload.int.spec.ts`.
 */
import type { PayloadRequest } from 'payload'
import { expect, it, vi } from 'vitest'

import sample from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { checkPlanUpload, validatePlanContent } from '../../src/ingest'
import { releaseFingerprint } from '../../src/lib/identity/releaseFingerprint'

type Raw = Record<string, unknown> & { META: Record<string, unknown>; LESSONS: object[] }

const { documents, ...META } = sample.META
const r3 = sample as unknown as Raw
const r2: Raw = { ...r3, schemaVersion: '1.2.0', META }
const withIds = (ids: object, raw: Raw = r3): Raw => ({ ...raw, META: { ...META, documents: ids } })
const edited = (raw: Raw): Raw => ({ ...raw, META: { ...raw.META, titleDoc: 'Another edition' } })

/** The plan as it was before it had any ARES ID. */
function legacy(): Raw {
  const { unitId: _unit, ...meta } = META
  const lessons = r2.LESSONS.map((row) => {
    const { lessonId: _lesson, ...rest } = row as { lessonId: string }
    return rest
  })
  return { ...r2, schemaVersion: '1.1.0', META: meta, LESSONS: lessons }
}

function version(id: number, raw: Raw, extra: object = {}) {
  const data = validatePlanContent(raw)
  return {
    ...data,
    lessons: (data.lessons as object[]).map((row, i) => ({ ...row, id: `row-${i}` })),
    id,
    semver: `${id}.0.0`,
    lessonPlan: 7,
    releaseFingerprint: releaseFingerprint(data) as string | null,
    ...extra,
  }
}

/** Reads hide the document IDs unless they are asked for, as the collection does. */
function request(history: ReturnType<typeof version>[], retired: string[] = []) {
  const bound = history.some(({ meta }) => (meta as { unitId?: string }).unitId)
  const plan = {
    id: 7,
    subjectGrade: 9,
    officialVersion: history.at(-1)!.id,
    ...(bound ? { aresUnitId: META.unitId } : {}),
    aresLessons: bound
      ? sample.LESSONS.map(({ lessonId }) => ({ lessonId, retired: retired.includes(lessonId) }))
      : [],
  }
  const shown = (row: (typeof history)[number], showHiddenFields?: boolean) => {
    if (showHiddenFields) return row
    const { documents: _hidden, ...meta } = row.meta as Record<string, unknown>
    return { ...row, meta }
  }
  const find = vi.fn(async ({ collection, showHiddenFields, where }) => {
    if (collection === 'lesson-bundle-versions')
      return { docs: history.map((row) => shown(row, showHiddenFields)) }
    // A legacy plan is not found by its unit ID, only by its name.
    if (collection === 'lesson-plans')
      return { docs: !bound && where.or?.[0].aresUnitId.equals ? [] : [plan] }
    return { docs: [{ id: collection === 'subjects' ? 4 : 9 }] }
  })
  const findByID = vi.fn(async ({ id, showHiddenFields }) =>
    shown(
      history.find((row) => row.id === id)!,
      showHiddenFields,
    ),
  )
  return { payload: { find, findByID } } as unknown as PayloadRequest
}

async function check(
  req: PayloadRequest,
  raw: Raw,
  release?: { id: string; date: string },
): Promise<{ decision?: object; error?: string }> {
  const { base, official, refused } = await checkPlanUpload(req, [
    { name: 'plan.json', extract: () => raw, release },
  ])
  const error = base.rejected[0]?.error ?? refused[0]?.message
  return error ? { error } : { decision: official[0] }
}

const named = { aresReleaseId: 'October', aresReleaseDate: '2026-10-01' }
const october = { id: 'October', date: '2026-10-01' }
const december = { id: 'December', date: '2026-12-23' }
const conflict =
  'The document IDs do not match this saved release. Check the document IDs in the upstream file.'

it.each([
  { manifest: 'no manifest', release: undefined, saved: {} },
  { manifest: 'the same release ID', release: october, saved: named },
  { manifest: 'a new release ID', release: december, saved: named },
])('adds document IDs to the saved release with $manifest', async ({ release, saved }) => {
  const { decision } = await check(request([version(1, r2, saved)]), r3, release)
  expect(decision).toMatchObject({
    decision: 'alreadyHere',
    willMove: false,
    documentIds: { id: 1, semver: '1.0.0' },
    reason:
      'You already have this exact plan (version 1.0.0). Its document IDs are added to that version. Nothing else changes.',
  })
  expect(decision).not.toHaveProperty('retirement')

  // Once the version has them, the same upload writes nothing.
  const again = await check(request([version(1, r3, saved)]), r3, release)
  expect(again.decision).toMatchObject({
    decision: 'alreadyHere',
    reason: 'You already have this exact plan (version 1.0.0). Nothing changes.',
  })
  expect(again.decision).not.toHaveProperty('documentIds')

  // Different IDs, one more ID, or one fewer: all are a conflict.
  const { SummaryTable: _none, ...fewer } = documents
  for (const ids of [
    { ...documents, SummaryTable: 'ARES-D-00001177' },
    { ...documents, LessonSequence: 'ARES-D-00001177' },
    fewer,
  ]) {
    const refused = await check(request([version(1, r3, saved)]), withIds(ids), release)
    expect(refused).toEqual({ error: conflict })
  }
  const extra = await check(request([version(1, withIds(fewer), saved)]), r3, release)
  expect(extra).toEqual({ error: conflict })
})

it('treats a 1.2.0 file of a version that has document IDs as already here', async () => {
  const { decision } = await check(request([version(1, r3)]), r2)
  expect(decision).toMatchObject({ decision: 'alreadyHere' })
  expect(decision).not.toHaveProperty('documentIds')
})

it('keeps a 1.2.0 file under a new release ID a new release, as before', async () => {
  const { decision } = await check(request([version(1, r2, named)]), r2, december)
  expect(decision).toMatchObject({ decision: 'new', incomingSemver: '2.0.0' })
})

it('imports a 1.3.0 file with other content as a new release', async () => {
  const { decision } = await check(request([version(1, r2)]), edited(r3))
  expect(decision).toMatchObject({ decision: 'new', incomingSemver: '2.0.0', willMove: true })
  expect(decision).not.toHaveProperty('documentIds')
})

it('still refuses a release ID that is here with other content', async () => {
  const { error } = await check(request([version(1, r2, named)]), edited(r3), october)
  expect(error).toContain('its contents differ from the October release already here')
})

it('adds document IDs together with the unit and lesson IDs of a legacy version', async () => {
  const { decision, error } = await check(request([version(1, legacy())]), r3)
  expect(error).toBeUndefined()
  expect(decision).toMatchObject({
    decision: 'alreadyHere',
    adoption: { id: 1, semver: '1.0.0' },
    identity: { unitId: META.unitId, documents },
  })
})

it('gives the IDs to a retained release and never to an equal copy a person saved', async () => {
  // The first lesson is retired, so the whole plan is a retained older snapshot.
  const newest = { ...edited(r2), LESSONS: r2.LESSONS.slice(1) }
  const retired = [sample.LESSONS[0].lessonId]
  const copy = version(5, r2, { semver: '1.0.1', releaseFingerprint: null })
  const release = version(1, r2)
  const { decision } = await check(request([copy, release, version(2, newest)], retired), r3)
  expect(decision).toMatchObject({ decision: 'alreadyHere', documentIds: { id: 1 } })

  const onlyCopy = await check(request([copy, version(2, newest)], retired), r3)
  expect(onlyCopy.decision).toMatchObject({
    decision: 'alreadyHere',
    reason: 'You already have this exact plan (version 1.0.1). Nothing changes.',
  })
  expect(onlyCopy.decision).not.toHaveProperty('documentIds')
})
