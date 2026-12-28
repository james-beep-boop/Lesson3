import { PgDialect } from 'drizzle-orm/pg-core'
import type { Payload } from 'payload'
import { beforeEach, expect, it, vi } from 'vitest'

import { newestMaterialsDate } from '../../src/ingest/schoolSetup/installed'
import { setupStatus } from '../../src/ingest/schoolSetup/status'
import type { SystemSetting } from '../../src/payload-types'

vi.mock('../../src/ingest/schoolSetup/installed', () => ({
  newestMaterialsDate: vi.fn(async () => '2026-12-10'),
}))

beforeEach(() => vi.mocked(newestMaterialsDate).mockClear())

function setupFixture() {
  const execute = vi.fn().mockResolvedValue({
    rows: [{ id: 21, task: 'prewarmDeckArtifacts', input: { deckVersionId: 2 }, has_error: false }],
  })
  const findJob = vi.fn(async (): Promise<{ hasError: boolean; completedAt: null } | null> => ({
    hasError: false,
    completedAt: null,
  }))
  const settings = { setupMaterialsJobId: 1 } as SystemSetting
  const findSettings = vi.fn(async () => settings)
  const payload = {
    count: vi.fn(async () => ({ totalDocs: 1 })),
    findByID: findJob,
    findGlobal: findSettings,
    db: { drizzle: { execute } },
  } as unknown as Payload
  return { execute, findJob, findSettings, payload, settings }
}

it('omits the materials date while importing or preparing', async () => {
  const { execute, payload, settings } = setupFixture()
  const importing = await setupStatus(payload, settings)
  expect(importing.state).toBe('importing')
  expect(importing).not.toHaveProperty('materialsDate')

  settings.setupPreparation = { plans: [], decks: [2], startedAt: '2026-12-01T00:00:00Z' }
  const preparing = await setupStatus(payload, settings)
  expect(preparing.state).toBe('preparing')
  expect(preparing).not.toHaveProperty('materialsDate')
  expect(newestMaterialsDate).not.toHaveBeenCalled()
  const { params } = new PgDialect().sqlToQuery(execute.mock.calls[1]![0])
  settings.setupPreparation = JSON.parse(params[0] as string)
  expect(settings.setupPreparation).toMatchObject({ jobIds: [21] })

  execute.mockResolvedValue({ rows: [] })
  expect(await setupStatus(payload, settings)).toMatchObject({
    state: 'ready',
    materialsDate: '2026-12-10',
  })
  expect(newestMaterialsDate).toHaveBeenCalledExactlyOnceWith(payload)
})

it('keeps the installed materials date when setup has no import or an import or render failed', async () => {
  const { execute, findJob, payload, settings } = setupFixture()
  expect(await setupStatus(payload, { ...settings, setupMaterialsJobId: null })).toMatchObject({
    state: 'empty',
    materialsDate: '2026-12-10',
  })

  findJob.mockResolvedValue({ hasError: true, completedAt: null })
  expect(await setupStatus(payload, settings)).toMatchObject({
    state: 'importFailed',
    materialsDate: '2026-12-10',
  })

  settings.setupPreparation = { plans: [], decks: [2], startedAt: new Date().toISOString() }
  execute.mockResolvedValue({
    rows: [{ id: 21, task: 'prewarmDeckArtifacts', input: { deckVersionId: 2 }, has_error: true }],
  })
  expect(await setupStatus(payload, settings)).toMatchObject({
    state: 'renderFailed',
    materialsDate: '2026-12-10',
  })
})

it.each(['generateVersionArtifact', 'prewarmDeckArtifacts'] as const)(
  'keeps preparing after a %s failure while other jobs are pending',
  async (task) => {
    const { execute, payload, settings } = setupFixture()
    settings.setupPreparation = {
      plans: [1, 3],
      decks: [2],
      startedAt: '2026-12-01T00:00:00Z',
      jobIds: [21, 22],
    }
    const failed = {
      id: 21,
      task,
      input: task === 'generateVersionArtifact' ? { versionId: 1 } : { deckVersionId: 2 },
      has_error: true,
    }
    execute.mockResolvedValueOnce({
      rows: [failed, { id: 22, task: 'generateVersionArtifact', input: { versionId: 3 } }],
    })
    expect(await setupStatus(payload, settings)).toMatchObject({
      state: 'preparing',
      failedCount: 1,
      done: 1,
      total: 3,
    })
    expect(execute).toHaveBeenCalledTimes(1)
    execute.mockResolvedValueOnce({ rows: [failed] })
    expect(await setupStatus(payload, settings)).toMatchObject({
      state: 'renderFailed',
      failedCount: 1,
      done: 2,
      total: 3,
    })
  },
)

it.each([false, true])(
  'stores and reuses the final result when a file failed: %s',
  async (failed) => {
    const { execute, payload, settings } = setupFixture()
    settings.setupPreparation = {
      plans: [1],
      decks: [],
      startedAt: '2026-12-01T00:00:00Z',
      jobIds: [21],
    }
    execute.mockResolvedValueOnce({
      rows: failed
        ? [{ id: 21, task: 'generateVersionArtifact', input: { versionId: 1 }, has_error: true }]
        : [],
    })
    const result = { state: failed ? 'renderFailed' : 'ready', failedCount: Number(failed) }
    expect(await setupStatus(payload, settings)).toMatchObject(result)
    const dialect = new PgDialect()
    const read = dialect.sqlToQuery(execute.mock.calls[0]![0])
    expect(read.sql).toContain('id IN ($1)')
    expect(read.params).toEqual([21])
    const write = dialect.sqlToQuery(execute.mock.calls[1]![0])
    expect(write.sql).toContain('WHERE setup_materials_job_id IS NOT DISTINCT FROM $2')
    expect(write.params.slice(1)).toEqual([1, JSON.stringify(settings.setupPreparation)])
    settings.setupPreparation = JSON.parse(write.params[0] as string)
    expect(settings.setupPreparation).toMatchObject({
      completion: { at: expect.any(String), failedCount: Number(failed) },
    })
    execute.mockClear()
    expect(await setupStatus(payload, settings)).toMatchObject(result)
    expect(execute).not.toHaveBeenCalled()
  },
)

it('reports the import as ready when only the committed setup record could be saved', async () => {
  const { findJob, payload, settings } = setupFixture()
  settings.setupPreparation = { installed: true }
  expect((await setupStatus(payload, settings)).state).toBe('importing')

  findJob.mockResolvedValueOnce(null)
  expect(await setupStatus(payload, settings)).toMatchObject({
    state: 'ready',
    materialsDate: '2026-12-10',
  })
})

it('finds preparation if the import finishes between reading settings and reading the job', async () => {
  const { findJob, findSettings, payload, settings } = setupFixture()
  findJob.mockResolvedValueOnce(null)
  findSettings.mockResolvedValueOnce({
    ...settings,
    setupPreparation: { plans: [1], decks: [2], startedAt: new Date().toISOString() },
  })
  expect(await setupStatus(payload, settings)).toMatchObject({
    state: 'preparing',
    done: 1,
    total: 2,
  })
})
