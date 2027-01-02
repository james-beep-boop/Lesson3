import type { PayloadRequest } from 'payload'
import { expect, it, vi } from 'vitest'

import { deckImportHistory } from '../../src/decks/importDeck'
import { releasePreview } from '../../src/ingest/releasePreview'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { Prepared } from '../../src/ingest/types'

it('checks the held numbers of all lesson plans in one query', async () => {
  const execute = vi.fn().mockResolvedValue({ rows: [{ parent_id: '7', semver: '2.0.0' }] })
  const plans = [
    { id: 7, officialVersion: 71, round: 1 },
    { id: 8, officialVersion: 81, round: 2 },
  ]
  const versions = plans.map(({ id, officialVersion, round }) => ({
    id: officialVersion,
    lessonPlan: id,
    round,
    semver: '1.0.0',
  }))
  const req = {
    payload: {
      db: { drizzle: { execute } },
      find: async ({ collection }: { collection: string }) => ({
        docs: collection === 'lesson-plans' ? plans : versions,
      }),
    },
  } as unknown as PayloadRequest
  const prepared: Prepared[] = plans.map(({ id }) => ({
    name: `plan-${id}.json`,
    data: rawToBundle({ META: { subject: 'Biology' } }),
    subjectGrade: 1,
    taxonomy: { subject: 'Biology', grade: 10 },
    substrandId: String(id),
    existingPlanId: id,
    binding: null,
    identity: null,
    warnings: [],
    fingerprint: 'new-release',
  }))

  const { preview } = await releasePreview(req.payload, prepared, req)
  expect(preview).toMatchObject([
    { plan: 7, incomingSemver: '3.0.0' },
    { plan: 8, incomingSemver: '2.0.0' },
  ])
  expect(execute).toHaveBeenCalledTimes(1)
})

it('changes the next presentation upload number when its hold is purged', async () => {
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ parent_id: '7', semver: '2.0.0' }] })
    .mockResolvedValueOnce({ rows: [] })
  const req = {
    payload: {
      db: { drizzle: { execute } },
      find: async () => ({ docs: [{ id: 71, semver: '1.0.0', round: 1 }] }),
    },
  } as unknown as PayloadRequest
  const deck = { id: 7, officialVersion: 71, round: 1 }

  expect((await deckImportHistory(req, deck)).nextMajor).toBe('3.0.0')
  expect((await deckImportHistory(req, deck)).nextMajor).toBe('2.0.0')
})
