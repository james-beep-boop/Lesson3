/**
 * Issue 653: the presentation prewarm job renders the PowerPoint, then the PDF made from it, for
 * the deck version it is given. Same queue rules as the lesson-plan prewarm: it takes no request
 * conversion slot and does not step aside on its own, so a teacher's click is never answered
 * "Downloads are busy" because of background work.
 *
 * It renders the version even if the deck's Official pointer reads differently: the Decks hook
 * queues before the pointer commits, so a re-check could skip a real new Official.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const file = vi.fn(async (_kind: 'pptx' | 'pdf') => Buffer.from('slides'))
vi.mock('../../src/decks/renderVersion', () => ({
  deckVersionRenderer: vi.fn(async () => ({ file })),
}))

import { prewarmDeckArtifactsTask } from '../../src/jobs/prewarmDeckArtifacts'
import { runWithConversionSlot } from '../../src/lib/conversionLimit'

afterEach(() => {
  file.mockClear()
})

type Records = Record<string, Record<string, unknown> | null>

function fakePayload(change: Records = {}) {
  const records: Records = {
    'deck-versions': { id: 7, deck: 3, createdAt: '2026-12-07T00:00:00.000Z', spec: {} },
    decks: { id: 3, officialVersion: 7, lessonPlan: 5, substrandId: '1.1', lessonNumber: 1 },
    'lesson-plans': { id: 5, officialVersion: 11 },
    'lesson-bundle-versions': { id: 11, meta: { substrand_id: '1.1' }, lessons: [{ number: 1 }] },
    ...change,
  }
  return {
    findByID: vi.fn(async ({ collection }: { collection: string }) => records[collection]),
    logger: { info: vi.fn(), error: vi.fn() },
  }
}

const run = (payload: ReturnType<typeof fakePayload>) =>
  (prewarmDeckArtifactsTask.handler as (args: never) => Promise<unknown>)({
    input: { deckVersionId: 7 },
    req: { payload },
  } as never)

const rendered = () => file.mock.calls.map(([kind]) => kind)

describe('presentation prewarm job', () => {
  it('renders the PowerPoint, then the PDF', async () => {
    await run(fakePayload())
    expect(rendered()).toEqual(['pptx', 'pdf'])
  })

  it('renders the version it was given even when the pointer it reads is another version', async () => {
    const payload = fakePayload({
      decks: { id: 3, officialVersion: 8, lessonPlan: 5, substrandId: '1.1', lessonNumber: 1 },
    })
    await run(payload)
    expect(rendered()).toEqual(['pptx', 'pdf'])
  })

  it('takes no request conversion slot and renders while requests hold every slot', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const requests = [runWithConversionSlot(() => held), runWithConversionSlot(() => held)]
    expect(await runWithConversionSlot(async () => 'third')).toBeNull() // every slot is taken
    await run(fakePayload())
    expect(rendered()).toEqual(['pptx', 'pdf'])
    release()
    await Promise.all(requests)
  })

  it.each([
    ['the presentation version is gone', { 'deck-versions': null }],
    [
      'the Official plan no longer has the lesson',
      { 'lesson-bundle-versions': { id: 11, meta: { substrand_id: '1.1' }, lessons: [] } },
    ],
    [
      'the Official plan is another sub-strand',
      {
        'lesson-bundle-versions': {
          id: 11,
          meta: { substrand_id: '2.2' },
          lessons: [{ number: 1 }],
        },
      },
    ],
  ])('renders nothing when %s', async (_, change) => {
    await run(fakePayload(change as Records))
    expect(rendered()).toEqual([])
  })
})
