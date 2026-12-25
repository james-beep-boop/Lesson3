import type { Payload } from 'payload'
import { expect, it, vi } from 'vitest'

import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { commitAresUpload } from '../../src/ingest/aresUpload/commit'
import { indexAresFolder } from '../../src/ingest/aresUpload/folder'
import type { CleanupWarning, UploadContext, UploadRow } from '../../src/ingest/aresUpload/types'
import { importLessons } from '../../src/ingest/importLessons'

vi.mock('payload', async (original) => ({
  ...(await original<typeof import('payload')>()),
  createLocalReq: vi.fn(async () => ({})),
}))
vi.mock('../../src/ingest/aresUpload/folder', async (original) => ({
  ...(await original<typeof import('../../src/ingest/aresUpload/folder')>()),
  indexAresFolder: vi.fn(),
}))
vi.mock('../../src/ingest/aresUpload/check', () => ({ checkAresUpload: vi.fn() }))
vi.mock('../../src/ingest/aresUpload/commit', async (original) => ({
  ...(await original<typeof import('../../src/ingest/aresUpload/commit')>()),
  commitAresUpload: vi.fn(),
}))

function row(id: string, status: UploadRow['status'], fields?: Partial<UploadRow>): UploadRow {
  return { id, file: `${id}.json`, status, sentence: '', ...fields }
}

async function run(
  reports: UploadRow[][],
  yes: boolean,
  approve = true,
  cleanupWarnings: CleanupWarning[] = [],
) {
  vi.resetAllMocks()
  vi.mocked(commitAresUpload, { partial: true }).mockResolvedValue({ cleanupWarnings })
  const units = reports.map((_, i) => ({ label: `Unit ${i + 1}`, files: [] }))
  vi.mocked(indexAresFolder).mockResolvedValue({
    officialPlans: [],
    units,
    unitsFor: () => units,
    manifest: undefined,
    warnings: [],
    readUnit: async (unit) => ({
      inputs: [],
      digest: String(units.findIndex(({ files }) => files === unit.files)),
    }),
  })
  vi.mocked(checkAresUpload).mockImplementation(async (_req, _inputs, digest) => ({
    ctx: { refusedSets: new Map() } as UploadContext,
    report: {
      rows: reports[Number(digest)],
      plans: [],
      missing: [],
      taxonomyDecided: true,
      checkToken: digest,
    },
    tokenFor: () => digest,
  }))
  const print = vi.fn<(line: string) => void>()
  const ask = vi.fn().mockResolvedValue(approve)
  const exitCode = await importLessons({} as Payload, '/import', { yes, ask, print })
  const commits = vi.mocked(commitAresUpload).mock.calls.map(([, selected]) => [...selected])
  return { exitCode, lines: print.mock.calls.map(([line]) => line), ask, commits }
}

it('prints cleanup warnings and document titles while reporting a successful import', async () => {
  const pictures =
    'Your materials are installed. Older presentation pictures could not be checked for removal.'
  const documents =
    'Your materials are installed. 2 older supporting documents could not be moved to Recently deleted. Delete them in Manage.'
  const { exitCode, lines, commits } = await run([[row('plan', 'new')]], true, true, [
    { message: pictures },
    {
      message: documents,
      documents: [
        { id: 41, title: 'Student handout.pdf' },
        { id: 42, title: 'Teacher notes.pdf' },
      ],
    },
  ])

  expect(exitCode).toBe(0)
  expect(commits).toEqual([['plan']])
  expect(lines).toEqual([
    `Unit 1: imported 1 file. ${pictures} ${documents} (Student handout.pdf, Teacher notes.pdf)`,
  ])
})

it('imports new presentations and supporting files with an older plan release', async () => {
  const { exitCode, lines, commits } = await run(
    [
      [
        row('plan', 'unchanged', { olderRelease: true, detail: 'This ARES release is older.' }),
        row('presentation', 'new'),
        row('picture', 'new', { requires: ['presentation'] }),
        row('quick-check', 'new'),
      ],
    ],
    true,
  )
  expect(exitCode).toBe(0)
  expect(commits).toEqual([['presentation', 'picture', 'quick-check']])
  expect(lines).toEqual(['Unit 1: imported 3 files. plan.json: This ARES release is older.'])
})

it.each([
  'Deletes a saved version from a person. The new copy becomes the Official presentation in place of version 1.1.0.',
  'Deletes one draft. The new copy becomes the Official presentation in place of version 1.0.0.',
])('--yes refuses replacements that need individual confirmation (%s)', async (detail) => {
  const { exitCode, lines, ask, commits } = await run(
    [
      [row('presentation', 'replace', { individual: true, detail }), row('quick-check', 'new')],
      [row('other-presentation', 'replace', { detail: 'Deletes the imported version.' })],
    ],
    true,
  )
  expect(exitCode).toBe(4)
  expect(ask).not.toHaveBeenCalled()
  expect(commits).toEqual([['other-presentation']])
  expect(lines[0]).toContain('refused')
  expect(lines[0]).toContain(detail)
  expect(lines[1]).toContain('imported 1 file')
  expect(lines[1]).toContain('Deletes the imported version.')
})

it('asks separately and logs each replacement that deletes saved work', async () => {
  const detail = 'Deletes one saved version and one draft.'
  const restoreNote = 'You can restore it from Manage → Recently deleted for 30 days.'
  const { exitCode, lines, ask, commits } = await run(
    [
      [
        row('plan', 'replace', {
          kind: 'lesson-plan',
          detail: 'Changes Official from version 1.0.0 to 2.0.0.',
        }),
        row('first-presentation', 'replace', { individual: true, detail }),
        row('second-presentation', 'replace', { individual: true, detail }),
      ],
    ],
    false,
  )
  expect(exitCode).toBe(0)
  expect(ask.mock.calls).toEqual([
    [
      'Unit 1. plan.json: Changes Official from version 1.0.0 to 2.0.0. Confirm these replacements?',
      false,
    ],
    [`Unit 1. first-presentation.json: ${detail} Replace this presentation? ${restoreNote}`, false],
    [
      `Unit 1. second-presentation.json: ${detail} Replace this presentation? ${restoreNote}`,
      false,
    ],
  ])
  expect(commits).toEqual([['plan', 'first-presentation', 'second-presentation']])
  expect(lines).toEqual([
    `Unit 1: imported 3 files. plan.json: Changes Official from version 1.0.0 to 2.0.0. / first-presentation.json: ${detail} / second-presentation.json: ${detail}`,
  ])
})

it('writes nothing for a unit when its individual replacement is declined', async () => {
  const { exitCode, lines, commits, ask } = await run(
    [[row('presentation', 'replace', { individual: true }), row('quick-check', 'new')]],
    false,
    false,
  )
  expect(exitCode).toBe(4)
  expect(ask).toHaveBeenCalledOnce()
  expect(commits).toEqual([])
  expect(lines).toEqual([expect.stringContaining('The replacements were not confirmed')])
})

it('keeps the stored document when the file is from an older release, and says what used names', async () => {
  const detail = 'This file is from an older ARES release.'
  const { exitCode, lines, ask, commits } = await run(
    [
      [
        row('older', 'replace', {
          individual: true,
          olderRelease: true,
          placedBy: 'id',
          detail,
        }),
        row('quick-check', 'new', { placedBy: 'quiz list' }),
        row('materials', 'new', { placedBy: 'id' }),
      ],
    ],
    true,
  )
  expect(exitCode).toBe(0)
  expect(ask).not.toHaveBeenCalled()
  expect(commits).toEqual([['quick-check', 'materials']])
  expect(lines).toEqual([
    `Unit 1: imported 2 files. older.json: ${detail} Placed by document or lesson ID: 2 files. Placed by file name, quiz list or title: 1 file.`,
  ])
})

it('imports the other files when a document is left out because of its ARES ID', async () => {
  const detail = 'A newer copy of this document, with an ARES document ID, is already here.'
  const held = row('older-copy', 'refused', { heldById: true, detail })
  const clash = row('clash', 'check', { heldById: true, detail: 'Another document has this ID.' })
  const { exitCode, lines, commits } = await run(
    [
      [held, clash, row('newer', 'replace', { placedBy: 'id', detail: 'Replaces “old.pdf”.' })],
      [held],
      // A file refused for any other reason still stops its unit.
      [held, row('unknown', 'unrecognised', { detail: 'Unknown file.' }), row('plan', 'new')],
    ],
    true,
  )
  expect(exitCode).toBe(2)
  expect(commits).toEqual([['newer']])
  const left = `Not imported: older-copy.json: ${detail}`
  expect(lines).toEqual([
    `Unit 1: imported 1 file. newer.json: Replaces “old.pdf”. ${left} / clash.json: Another document has this ID. Placed by document or lesson ID: 1 file. Placed by file name, quiz list or title: 0 files.`,
    `Unit 2: unchanged. ${left}`,
    `Unit 3: refused. older-copy.json: ${detail} / unknown.json: Unknown file.`,
  ])
})

it('says which documents it does not store, even when nothing else is new', async () => {
  const sentence = 'Reference figures. This app makes this document itself.'
  const figures = (id: string) => row(id, 'info', { notKept: true, sentence })
  const { exitCode, lines } = await run(
    [[figures('one'), row('materials', 'new'), figures('two')], [figures('three')]],
    true,
  )
  expect(exitCode).toBe(0)
  expect(lines).toEqual([
    `Unit 1: imported 1 file. ${sentence} 2 files: one.json and two.json.`,
    `Unit 2: unchanged. ${sentence} 1 file: three.json.`,
  ])
})
