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
function request(
  history: ReturnType<typeof version>[],
  retired: string[] = [],
  holders: object[] = [],
) {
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
  const db = { drizzle: { execute: async () => ({ rows: holders }) } }
  return { payload: { db, find, findByID } } as unknown as PayloadRequest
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

const without = (raw: Raw, lesson: number): Raw => ({
  ...raw,
  LESSONS: raw.LESSONS.filter((_, i) => i !== lesson),
})

it('gives the IDs to a retained release and never to an equal copy a person saved', async () => {
  // The first lesson is retired, so the whole plan is a retained older snapshot.
  const newest = without(edited(r2), 0)
  const retired = [sample.LESSONS[0].lessonId]
  const copy = version(5, r2, { semver: '1.0.1', releaseFingerprint: null })
  const history = [copy, version(1, r2), version(2, newest)]
  const { decision } = await check(request(history, retired), r3)
  expect(decision).toMatchObject({ decision: 'alreadyHere', documentIds: { id: 1 } })

  const onlyCopy = await check(request([copy, version(2, newest)], retired), r3)
  expect(onlyCopy.error).toContain(`${retired[0]} was retired in this unit`)
})

it.each([
  { saved: 'no document IDs', copy: r2, file: r3 },
  { saved: 'other document IDs', copy: withIds({ LessonSequence: 'ARES-D-00001177' }), file: r3 },
  { saved: 'document IDs the file lacks', copy: r3, file: r2 },
  { saved: 'the same document IDs', copy: r3, file: r3, here: true },
  { saved: 'no document IDs, like the file', copy: r2, file: r2, here: true },
])(
  'compares a file with a person’s copy that has the same wording and $saved',
  async ({ copy, file, here = false }) => {
    // The current release has one lesson more than the file, whose wording only a person has saved.
    const wording = (raw: Raw) => without(edited(raw), 3)
    const history = [
      version(1, without(r2, 3)),
      version(5, wording(copy), { semver: '1.0.1', releaseFingerprint: null }),
      version(2, r2),
    ]
    const { decision, error } = await check(request(history), wording(file))
    expect(error).toBeUndefined()
    if (here) {
      expect(decision).toMatchObject({ decision: 'alreadyHere' })
      return expect(decision).not.toHaveProperty('retirement')
    }
    expect(decision).toMatchObject({
      decision: 'new',
      retirement: { retirements: [{ lessonId: sample.LESSONS[3].lessonId }] },
    })
  },
)

it('recognises the current plan, and gives nothing to one it replaced with the same content', async () => {
  const replaced = { ...named, round: 1, replacedAt: '2026-12-23T12:00:00Z' }
  const december2 = { aresReleaseId: december.id, aresReleaseDate: december.date }
  const archived = version(1, r2, replaced)
  for (const release of [undefined, december]) {
    const repeat = await check(
      request([archived, version(2, r3, { ...december2, round: 2 })]),
      r3,
      release,
    )
    expect(repeat.decision).toMatchObject({ decision: 'alreadyHere', willMove: false })
    expect(repeat.decision).not.toHaveProperty('documentIds')
    const adds = await check(
      request([archived, version(2, r2, { ...december2, round: 2 })]),
      r3,
      release,
    )
    expect(adds.decision).toMatchObject({ documentIds: { id: 2 } })
  }
  for (const [current, release] of [
    [r3, october],
    [edited(r3), undefined],
  ] as const) {
    const refused = await check(request([archived, version(2, current, { round: 2 })]), r3, release)
    expect(refused.decision).toMatchObject({ decision: 'replacedNotImported' })
    expect(refused.decision).not.toHaveProperty('documentIds')
  }

  // Also while the file is checked for retiring a lesson: only the current plan can be matched.
  const retiring = await check(
    request([
      version(1, without(r2, 3), replaced),
      version(2, without(r2, 3), { round: 2 }),
      version(3, r2, { round: 2 }),
    ]),
    without(r3, 3),
  )
  expect(retiring.decision).toMatchObject({ decision: 'alreadyHere', documentIds: { id: 2 } })
})

it('refuses an ID that a presentation has, without naming the presentation (issue 1201)', async () => {
  const held = {
    id: documents.SummaryTable,
    kind: 'Handout',
    plan: null,
    deck: 5,
    name: 'Secret title',
  }
  const { error } = await check(request([version(3, r2)], [], [held]), r3)
  expect(error).toContain('a saved presentation already uses this document ID')
  expect(error).not.toContain(held.name)
})

it('allows a saved document to keep its ID and refuses to give it to another plan or kind', async () => {
  const own = {
    id: documents.SummaryTable,
    kind: 'SummaryTable',
    plan: 7,
    deck: null,
    name: 'Secret title',
  }
  expect((await check(request([version(3, r2)], [], [own]), r3)).error).toBeUndefined()
  for (const held of [
    { ...own, plan: 8 },
    { ...own, kind: 'LessonSequence' },
  ]) {
    const { error } = await check(request([version(3, r2)], [], [own, held]), r3)
    expect(error).toContain('already uses this document ID')
    expect(error).toContain(`Technical details: META.documents.SummaryTable has ${own.id}`)
    expect(error).not.toContain(own.name)
  }
})
