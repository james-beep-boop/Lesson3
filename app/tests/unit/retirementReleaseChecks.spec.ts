import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { PayloadRequest } from 'payload'
import { expect, it, vi } from 'vitest'

import fixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { readAresUpload } from '../../src/ingest/aresUpload/inputs'
import { checkPlanUpload, validatePlanContent } from '../../src/ingest'
import { checkSupportingFiles } from '../../src/ingest/importSupportingFiles'
import { sha256 } from '../../src/ingest/lessonManifest'
import { parseSupportingFileName } from '../../src/ingest/supportingFileNames'
import { releaseFingerprint } from '../../src/lib/identity/releaseFingerprint'

const unitId = 'ARES-U-00000683'
const lessonIds = ['ARES-L-00006831', 'ARES-L-00006832', 'ARES-L-00006833']
const plan = (rows: number[]) => ({
  ...fixture,
  schemaVersion: '1.2.0',
  META: { ...fixture.META, unitId },
  UNIT: null,
  FINAL_EXPLANATION: null,
  SUMMARY_TABLE: null,
  LESSONS: rows.map((row, i) => ({
    ...fixture.LESSONS[row],
    number: i + 1,
    lessonId: lessonIds[row],
  })),
})
const version = (rows: number[], major: number, aresReleaseDate?: string) => {
  const data = validatePlanContent(plan(rows))
  return {
    ...data,
    id: major,
    semver: `${major}.0.0`,
    lessonPlan: 7,
    releaseFingerprint: releaseFingerprint(data),
    aresReleaseDate,
  }
}

type StoredVersion = Omit<ReturnType<typeof version>, 'releaseFingerprint'> & {
  releaseFingerprint: string | null
}

function request(history: StoredVersion[], retired?: string, userGrade = 9) {
  const saved = {
    id: 7,
    subjectGrade: 9,
    aresUnitId: unitId,
    officialVersion: history.at(-1)?.id,
    aresLessons: lessonIds.map((lessonId) => ({ lessonId, retired: lessonId === retired })),
  }
  const docs: Record<string, unknown[]> = {
    'lesson-plans': history.length ? [saved] : [],
    'lesson-bundle-versions': history,
    subjects: [{ id: 4 }],
    'subject-grades': [{ id: 9 }],
  }
  const find = vi.fn(async ({ collection }) => ({ docs: docs[collection] ?? [] }))
  const findByID = vi.fn(async ({ id, showHiddenFields }) => {
    const saved = history.find((version) => version.id === id)!
    if (showHiddenFields) return saved
    const meta = { ...(saved.meta as Record<string, unknown>) }
    delete meta.documents
    return { ...saved, meta }
  })
  return {
    payload: { find, findByID, db: { drizzle: { execute: async () => ({ rows: [] }) } } },
    user: { collection: 'users', assignments: [{ subjectGrade: userGrade, role: 'subjectAdmin' }] },
  } as unknown as PayloadRequest
}

it.each([undefined, { id: 'redistributed', date: '2026-12-08' }])(
  'recognises a retained shorter snapshot with manifest %s',
  async (release) => {
    const req = request([version([0, 1], 2), version([0, 1, 2], 3)])
    const { official } = await checkPlanUpload(req, [
      { name: 'shorter.json', extract: () => plan([0, 1]), release },
    ])
    expect(official).toEqual([
      expect.objectContaining({
        decision: 'alreadyHere',
        reason: expect.stringContaining('version 2.0.0'),
      }),
    ])
    expect(official[0].retirement).toBeUndefined()
  },
)

it.each([
  { change: 'adds a lesson', savedRows: [0, 1], currentRows: [0, 1, 2], retired: undefined },
  { change: 'retires a lesson', savedRows: [0, 1, 2], currentRows: [0, 2], retired: lessonIds[1] },
])(
  'recognises a saved R3 copy after a release $change',
  async ({ savedRows, currentRows, retired }) => {
    const documents = { LessonSequence: 'ARES-D-00000683', SummaryTable: 'ARES-D-00000684' }
    const raw = plan(savedRows)
    const exported = {
      ...raw,
      schemaVersion: '1.3.0',
      META: { ...raw.META, documents },
      LESSONS: raw.LESSONS.map((lesson, index) =>
        index === 0 ? { ...lesson, overview: 'A new lesson overview.' } : lesson,
      ),
    }
    const saved = {
      ...version(savedRows, 2),
      ...validatePlanContent(exported),
      semver: '1.0.1',
      releaseFingerprint: null,
    }
    const req = request([version(savedRows, 1), saved, version(currentRows, 3)], retired)
    const { base, official } = await checkPlanUpload(req, [
      { name: 'saved.json', extract: () => exported },
    ])
    expect(base.rejected).toEqual([])
    expect(official).toMatchObject([
      {
        decision: 'alreadyHere',
        reason: 'You already have this exact plan (version 1.0.1). Nothing changes.',
        willMove: false,
      },
    ])
    expect(official[0].retirement).toBeUndefined()
  },
)

it('skips an older named release with a retired ID and refuses the same ID in current releases', async () => {
  const req = request([version([0, 2], 3, '2026-12-08')], lessonIds[1])
  const check = (date: string) =>
    checkPlanUpload(req, [
      { name: 'full.json', extract: () => plan([0, 1, 2]), release: { id: 'full', date } },
    ])
  const old = await check('2026-12-01')
  expect(old.base.rejected).toEqual([])
  expect(old.official[0]).toMatchObject({ decision: 'olderNotImported', willMove: false })
  for (const date of ['2026-12-08', '2026-12-09']) {
    const current = await check(date)
    expect(current.official).toEqual([])
    expect(current.base.rejected[0].error).toContain(`${lessonIds[1]} was retired in this unit`)
  }
})

it('reports plan validation and duplicate retirement files to the administrator of the grade', async () => {
  const shorter = plan([0, 2])
  const invalid = { ...shorter, LESSONS: [{ ...shorter.LESSONS[0], duration: null }] }
  const files = [
    new File([JSON.stringify(shorter)], 'release.json'),
    new File([JSON.stringify(shorter)], 'copy.json'),
    new File([JSON.stringify(invalid)], 'invalid.json'),
  ]
  const { inputs, digest } = await readAresUpload(files)
  const check = (grade?: number) =>
    checkAresUpload(request([version([0, 1, 2], 2)], undefined, grade), inputs, digest, {
      destinations: {},
      replace: [],
      replaceAll: false,
    })
  const { report } = await check()
  for (const row of report.rows.slice(0, 2)) {
    expect(row).toMatchObject({
      status: 'refused',
      detail: expect.stringContaining('duplicate of'),
    })
    expect(row.denied).toBeUndefined()
  }
  expect(report.rows[2].detail).toContain('duration')
  const otherGrade = await check(10)
  expect(otherGrade.report.rows.slice(0, 2).every((row) => row.denied)).toBe(true)
})

it.each([
  { label: 'a new plan', req: () => request([]), rows: [0, 1, 2] },
  {
    label: 'a revision without a retirement',
    req: () => request([version([0, 1, 2], 2)]),
    rows: [0, 1, 2],
  },
  {
    label: 'a retirement outside the assigned grade',
    req: () => request([version([0, 1, 2], 2)], undefined, 10),
    rows: [0, 2],
  },
])('explains who can upload $label', async ({ req, rows }) => {
  const release = plan(rows)
  release.META.titleDoc = 'Updated lesson plan'
  const { inputs, digest } = await readAresUpload([
    new File([JSON.stringify(release)], 'plan.json'),
  ])
  const { report } = await checkAresUpload(req(), inputs, digest, {
    destinations: {},
    replace: [],
    replaceAll: false,
  })
  expect(report.rows[0]).toMatchObject({
    status: 'refused',
    denied: true,
    detail: expect.stringContaining('Only a Site administrator can upload lesson plans'),
  })
})

it('deduplicates companions of a renumbered lesson against its own stored files', async () => {
  const filename = 'public-wire.pdf'
  const directory = new URL('../fixtures/pdf-library/', import.meta.url)
  const bytes = await readFile(new URL(filename, directory))
  const inputs = ['QuickCheck', 'StudentMaterials'].map((label) => {
    const file = `Plan_L2_${label}.pdf`
    return { file, name: parseSupportingFileName(file)!, bytes, hash: sha256(bytes) }
  })
  const layout = version([0, 1, 2], 2)
  const check = (previousNumber: number) => {
    const payload = {
      collections: {
        'supporting-files': { config: { upload: { staticDir: fileURLToPath(directory) } } },
      },
      findByID: vi.fn(async ({ collection }) =>
        collection === 'lesson-plans' ? { officialVersion: layout.id } : layout,
      ),
      find: vi.fn(async () => ({
        docs: inputs.map(({ name }) => ({
          lessonPlan: 7,
          lessonNumber: previousNumber,
          lessonKey: `ares:${lessonIds[previousNumber - 1]}`,
          kind: name.kind,
          filesize: bytes.length,
          filename,
        })),
      })),
    }
    return checkSupportingFiles(inputs, { payload } as unknown as PayloadRequest, ({ kind }) => ({
      target: { id: 7, previousNumbers: { 2: 3 } },
      lessonNumber: 2,
      lessonKey: kind === 'quick-check' ? `ares:${lessonIds[2]}` : undefined,
    }))
  }
  expect((await check(2)).rows.map(({ status }) => status)).toEqual(['matched', 'matched'])
  expect((await check(3)).rows.map(({ status }) => status)).toEqual(['alreadyHere', 'alreadyHere'])
})
