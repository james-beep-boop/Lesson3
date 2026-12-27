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
    rows: [{ task: 'prewarmDeckArtifacts', input: { deckVersionId: 2 }, has_error: false }],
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

  settings.setupPreparation = { plans: [], decks: [2], startedAt: new Date().toISOString() }
  const preparing = await setupStatus(payload, settings)
  expect(preparing.state).toBe('preparing')
  expect(preparing).not.toHaveProperty('materialsDate')
  expect(newestMaterialsDate).not.toHaveBeenCalled()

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
    rows: [{ task: 'prewarmDeckArtifacts', input: { deckVersionId: 2 }, has_error: true }],
  })
  expect(await setupStatus(payload, settings)).toMatchObject({
    state: 'renderFailed',
    materialsDate: '2026-12-10',
  })
})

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
