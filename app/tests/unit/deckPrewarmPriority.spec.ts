/**
 * Issue 653: a teacher's conversion goes before background presentation prewarm. Requests render
 * inside the request, not through the job queue, so the queue order cannot give them priority; the
 * prewarm job instead waits before each render while a request holds a conversion slot.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const file = vi.fn(async (_kind: 'pptx' | 'pdf') => Buffer.from('slides'))
vi.mock('../../src/decks/renderVersion', () => ({
  deckVersionRenderer: vi.fn(async () => ({ file })),
}))

import { prewarmDeckArtifactsTask } from '../../src/jobs/prewarmDeckArtifacts'
import { runWithConversionSlot, waitForRequestConversions } from '../../src/lib/conversionLimit'

/** A request's conversion that holds its slot until `release` is called. */
function holdSlot() {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  const done = runWithConversionSlot(() => held)
  return { release, done }
}

const settled = async (promise: Promise<unknown>) => {
  let finished = false
  void promise.then(() => (finished = true))
  await new Promise((resolve) => setTimeout(resolve, 30))
  return finished
}

afterEach(() => {
  file.mockClear()
})

describe('background renders wait for request conversions', () => {
  it('waits while a request holds a slot and goes on once it is released', async () => {
    await waitForRequestConversions(1) // nothing running: returns at once

    const request = holdSlot()
    const waiting = waitForRequestConversions(1)
    expect(await settled(waiting)).toBe(false)
    request.release()
    await request.done
    expect(await settled(waiting)).toBe(true)
  })

  it('the prewarm job renders nothing while a teacher conversion runs', async () => {
    const records: Record<string, Record<string, unknown>> = {
      'deck-versions': { id: 7, deck: 3, createdAt: '2026-12-07T00:00:00.000Z', spec: {} },
      decks: { id: 3, officialVersion: 7, lessonPlan: 5, substrandId: '1.1', lessonNumber: 1 },
      'lesson-plans': { id: 5, officialVersion: 11 },
      'lesson-bundle-versions': { id: 11, meta: { substrand_id: '1.1' }, lessons: [{ number: 1 }] },
    }
    const payload = {
      findByID: vi.fn(async ({ collection }: { collection: string }) => records[collection]),
      logger: { info: vi.fn(), error: vi.fn() },
    }
    const request = holdSlot()
    const handler = prewarmDeckArtifactsTask.handler as (args: never) => Promise<unknown>
    const job = handler({ input: { deckVersionId: 7 }, req: { payload } } as never)

    expect(await settled(job)).toBe(false)
    expect(file).not.toHaveBeenCalled()
    request.release()
    await request.done
    await job
    expect(file.mock.calls.map(([kind]) => kind)).toEqual(['pptx', 'pdf'])
  })
})
