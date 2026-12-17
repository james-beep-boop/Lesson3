import type { Payload } from 'payload'
import { expect, it, vi } from 'vitest'

import { newestMaterialsDate } from '../../src/ingest/schoolSetup/installed'
import { setupStatus } from '../../src/ingest/schoolSetup/status'
import type { SystemSetting } from '../../src/payload-types'

vi.mock('../../src/ingest/schoolSetup/installed', () => ({
  newestMaterialsDate: vi.fn(async () => '2026-12-10'),
}))

it('includes the materials date only when preparation is ready', async () => {
  const execute = vi.fn().mockResolvedValue({
    rows: [{ task: 'prewarmDeckArtifacts', input: { deckVersionId: 2 }, has_error: false }],
  })
  const payload = {
    count: vi.fn(async () => ({ totalDocs: 1 })),
    findByID: vi.fn(async () => ({ hasError: false, completedAt: null })),
    db: { drizzle: { execute } },
  } as unknown as Payload
  const settings = { setupMaterialsJobId: 1 } as SystemSetting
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
