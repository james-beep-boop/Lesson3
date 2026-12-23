import type { PayloadRequest } from 'payload'
import { expect, it, vi } from 'vitest'

import { commitAresUpload } from '../../src/ingest/aresUpload/commit'
import type { UploadContext, UploadReport } from '../../src/ingest/aresUpload/types'
import {
  prewarmVersionArtifacts,
  replaceVersionArtifacts,
} from '../../src/jobs/prewarmVersionArtifacts'

vi.mock('../../src/jobs/prewarmVersionArtifacts', () => ({
  prewarmVersionArtifacts: vi.fn(),
  replaceVersionArtifacts: vi.fn(),
}))
vi.mock('../../src/jobs/prewarmDeckArtifacts', () => ({ prewarmDeckArtifacts: vi.fn() }))

function checkedUpload() {
  const committedVersions: number[] = []
  const pendingVersions: number[] = []
  const older = { id: 41, title: 'Older student materials.pdf' }
  const another = { id: 42, title: 'Older teacher notes.pdf' }
  const commit = vi.fn(async () => {
    committedVersions.push(...pendingVersions.splice(0))
  })
  const rollback = vi.fn(async () => {
    pendingVersions.length = 0
  })
  const remove = vi.fn(async () => {
    expect(committedVersions).toEqual([21])
    return { errors: [{ id: older.id, message: 'Delete failed' }] }
  })
  const log = vi.fn()
  const find = vi.fn()
  const req = {
    payload: {
      db: {
        beginTransaction: vi.fn(async () => 'upload'),
        commitTransaction: commit,
        rollbackTransaction: rollback,
      },
      findByID: vi.fn(async () => ({ id: 43 })),
      find,
      delete: remove,
      logger: { error: log },
    },
  } as unknown as PayloadRequest
  const ctx: UploadContext = {
    req,
    choices: { destinations: {}, replace: [] },
    rows: new Map(),
    plans: [],
    missing: [],
    refusedSets: new Map(),
    signatures: [],
    locks: { grades: [], plans: [], decks: [] },
    missingDestination: false,
    write: [
      async (tx) => {
        pendingVersions.push(21)
        tx.planVersions.push(21)
        tx.documents = [{ kept: 43, replaced: [older, another] }]
      },
    ],
  }
  const report: UploadReport = {
    rows: [],
    plans: [],
    missing: [],
    taxonomyDecided: true,
    checkToken: 'checked',
  }
  const checked = { ctx, report }
  return {
    ctx,
    older,
    another,
    committedVersions,
    pendingVersions,
    commit,
    rollback,
    remove,
    find,
    log,
    run: (deferPrewarm = false) =>
      commitAresUpload(checked, new Set(['upload']), async () => checked, {
        before: async () => {},
        after: async () => {},
        deferPrewarm,
      }),
  }
}

it('reports a committed upload with a warning naming only the older document that failed to move', async () => {
  const { run, older, committedVersions, rollback, log } = checkedUpload()
  const result = await run()
  expect(result.cleanupWarnings).toEqual([
    {
      message: expect.stringContaining('Your materials are installed. 1 older supporting document'),
      documents: [older],
    },
  ])
  expect(committedVersions).toEqual([21])
  expect(rollback).not.toHaveBeenCalled()
  expect(log).toHaveBeenCalledOnce()
})

it('warns about the older copies when the move throws and still tries to prepare the saved files', async () => {
  const { run, older, another, remove, log } = checkedUpload()
  remove.mockRejectedValueOnce(new Error('Delete failed'))
  vi.mocked(prewarmVersionArtifacts).mockClear().mockRejectedValueOnce(new Error('Prewarm failed'))
  expect((await run()).cleanupWarnings).toEqual([
    {
      message: expect.stringContaining('2 older supporting documents'),
      documents: [older, another],
    },
  ])
  expect(prewarmVersionArtifacts).toHaveBeenCalledOnce()
  expect(log).toHaveBeenCalledTimes(2)
})

it('reports a picture cleanup failure and still tries to move the older documents', async () => {
  const { run, ctx, find, remove, older, log } = checkedUpload()
  ctx.write.push(async (tx) => {
    tx.pictures.push({ lessonPlan: 2, lessonNumber: 1, artId: 'chalkboard', replaceIds: [5] })
  })
  find.mockRejectedValueOnce(new Error('Picture lookup failed'))
  expect((await run()).cleanupWarnings).toEqual([
    { message: expect.stringContaining('chalkboard') },
    { message: expect.stringContaining('1 older supporting document'), documents: [older] },
  ])
  expect(remove).toHaveBeenCalledOnce()
  expect(log).toHaveBeenCalledTimes(2)
})

it('rolls back a failure before commit and leaves the older documents alone', async () => {
  const { run, ctx, commit, rollback, remove, committedVersions, pendingVersions } = checkedUpload()
  ctx.write.push(async () => {
    throw new Error('Import write failed')
  })
  await expect(run()).rejects.toThrow('Import write failed')
  expect(rollback).toHaveBeenCalledExactlyOnceWith('upload')
  expect(commit).not.toHaveBeenCalled()
  expect(committedVersions).toEqual([])
  expect(pendingVersions).toEqual([])
  expect(remove).not.toHaveBeenCalled()
})

it('replaces the files of plans given document IDs after the commit, and says when it cannot', async () => {
  const { run, ctx, remove, committedVersions, log } = checkedUpload()
  remove.mockResolvedValue({ errors: [] })
  ctx.write.push(async (tx) => {
    tx.restamped.push(
      { id: 31, official: true, title: 'Indices' },
      { id: 32, official: false, title: 'Cells' },
    )
  })
  const replace = vi.mocked(replaceVersionArtifacts).mockReset()
  replace.mockImplementation(async (_req, id) => {
    expect(committedVersions).toEqual([21])
    if (id === 31) throw new Error('Permission denied')
  })
  const { cleanupWarnings } = await run()
  expect(replace.mock.calls.map(([, id, official]) => [id, official])).toEqual([
    [31, true],
    [32, false],
  ])
  expect(cleanupWarnings).toEqual([{ message: expect.stringContaining('prepared for Indices') }])
  expect(log).toHaveBeenCalledOnce()
})

it('still drops those files when setup prepares every Official itself, and none after a rollback', async () => {
  const restamp = async (tx: { restamped: object[] }) => {
    tx.restamped.push({ id: 31, official: true, title: 'Indices' })
  }
  const replace = vi.mocked(replaceVersionArtifacts).mockReset()
  const setup = checkedUpload()
  setup.ctx.write.push(restamp)
  await setup.run(true)
  expect(replace.mock.calls.map(([, id, official]) => [id, official])).toEqual([[31, false]])

  replace.mockReset()
  const failed = checkedUpload()
  failed.ctx.write.push(restamp, async () => {
    throw new Error('Import write failed')
  })
  await expect(failed.run()).rejects.toThrow('Import write failed')
  expect(replace).not.toHaveBeenCalled()
})
