/**
 * Issue 653: a teacher's work goes before background presentation prewarm. Requests render inside
 * the request, and interactive exports wait for the runner's current batch, so a prewarm job must not
 * hold its place in that batch while teachers wait. Before each render it checks for a request
 * conversion or an unfinished `interactive` job (waiting or already running beside it in the same
 * batch); if either is there it queues itself again a few
 * seconds later and ends at once, rendering nothing more.
 *
 * It also renders the version it is given even if the deck's Official pointer reads differently:
 * the Decks hook queues before the pointer commits, so a re-check could skip a real new Official.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderSql } from '../helpers/renderSql'

const file = vi.fn(async (_kind: 'pptx' | 'pdf') => Buffer.from('slides'))
vi.mock('../../src/decks/renderVersion', () => ({
  deckVersionRenderer: vi.fn(async () => ({ file })),
}))

import { PREWARM_DEFER_MS, prewarmDeckArtifactsTask } from '../../src/jobs/prewarmDeckArtifacts'
import { requestConversionsActive, runWithConversionSlot } from '../../src/lib/conversionLimit'

/** A request's conversion that holds its slot until `release` is called. */
function holdSlot() {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  const done = runWithConversionSlot(() => held)
  return { release, done }
}

afterEach(() => {
  file.mockReset()
  file.mockImplementation(async () => Buffer.from('slides'))
})

type Job = { queue: string; processing: boolean; completed: boolean; error: boolean }
const exportJob = (state: Partial<Job> = {}): Job => ({
  queue: 'interactive',
  processing: false,
  completed: false,
  error: false,
  ...state,
})

/**
 * A payload whose deck version 7 is Official (or not) and whose job table holds `jobs`. The fake
 * answers the priority query by the conditions it names, so a query that leaves out running jobs
 * (or counts finished ones) gives a different answer.
 */
function fakePayload({
  official = 7,
  jobs = () => [],
}: { official?: number; jobs?: () => Job[] } = {}) {
  const records: Record<string, Record<string, unknown>> = {
    'deck-versions': { id: 7, deck: 3, createdAt: '2026-12-07T00:00:00.000Z', spec: {} },
    decks: { id: 3, officialVersion: official, lessonPlan: 5, substrandId: '1.1', lessonNumber: 1 },
    'lesson-plans': { id: 5, officialVersion: 11 },
    'lesson-bundle-versions': { id: 11, meta: { substrand_id: '1.1' }, lessons: [{ number: 1 }] },
  }
  const execute = vi.fn(async (query: unknown) => {
    const { text } = renderSql(query)
    if (text.includes('"queue" =')) {
      const match = jobs().filter(
        (job) =>
          job.queue === 'interactive' &&
          (!text.includes('"processing" IS FALSE') || !job.processing) &&
          (!text.includes('"completed_at" IS NULL') || !job.completed) &&
          (!text.includes('"has_error" IS NOT TRUE') || !job.error),
      )
      return { rows: match.map(() => ({ '?column?': 1 })) }
    }
    return { rows: [] } // no prewarm job waiting
  })
  const queue = vi.fn(async (_args: Record<string, unknown>) => ({ id: 1 }))
  return {
    findByID: vi.fn(async ({ collection }: { collection: string }) => records[collection]),
    logger: { info: vi.fn(), error: vi.fn() },
    db: { drizzle: { execute } },
    jobs: { queue },
  }
}

const run = (payload: ReturnType<typeof fakePayload>) =>
  (prewarmDeckArtifactsTask.handler as (args: never) => Promise<unknown>)({
    input: { deckVersionId: 7 },
    req: { payload },
  } as never)

/** The prewarm jobs queued again for later, as [deckVersionId, delay in ms]. */
const requeued = (payload: ReturnType<typeof fakePayload>, before: number) =>
  payload.jobs.queue.mock.calls.map(([args]) => [
    (args.input as { deckVersionId: number }).deckVersionId,
    (args.waitUntil as Date).getTime() - before,
  ])

describe('background presentation renders step aside for teachers', () => {
  it('tells whether a request holds a conversion slot', async () => {
    expect(requestConversionsActive()).toBe(false)
    const request = holdSlot()
    expect(requestConversionsActive()).toBe(true)
    request.release()
    await request.done
    expect(requestConversionsActive()).toBe(false)
  })

  it('renders nothing and comes back later while a teacher conversion runs', async () => {
    const payload = fakePayload()
    const request = holdSlot()
    const before = Date.now()
    await run(payload) // ends at once: it does not wait for the request
    request.release()
    await request.done
    expect(file).not.toHaveBeenCalled()
    const [[id, delay]] = requeued(payload, before)
    expect(id).toBe(7)
    expect(delay).toBeGreaterThanOrEqual(PREWARM_DEFER_MS)
    expect(delay).toBeLessThan(PREWARM_DEFER_MS + 1_000)
  })

  it.each([
    ['waits to be claimed', exportJob()],
    ['is already running beside it', exportJob({ processing: true })],
  ])('renders nothing and comes back later while an interactive export %s', async (_, job) => {
    const payload = fakePayload({ jobs: () => [job] })
    await run(payload)
    expect(file).not.toHaveBeenCalled()
    expect(payload.jobs.queue).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a finished interactive export', exportJob({ processing: true, completed: true })],
    ['a failed interactive export', exportJob({ error: true })],
    ['a background job on the default queue', exportJob({ queue: 'default', processing: true })],
  ])('goes on rendering beside %s', async (_, job) => {
    const payload = fakePayload({ jobs: () => [job] })
    await run(payload)
    expect(file.mock.calls.map(([kind]) => kind)).toEqual(['pptx', 'pdf'])
    expect(payload.jobs.queue).not.toHaveBeenCalled()
  })

  it('stops after the PowerPoint when a teacher starts waiting, and leaves the PDF for later', async () => {
    let teacher = false
    file.mockImplementation(async () => {
      teacher = true // a teacher's export arrives while the PowerPoint renders
      return Buffer.from('slides')
    })
    const payload = fakePayload({ jobs: () => (teacher ? [exportJob({ processing: true })] : []) })
    await run(payload)
    expect(file.mock.calls.map(([kind]) => kind)).toEqual(['pptx'])
    expect(payload.jobs.queue).toHaveBeenCalledTimes(1)
  })

  it('renders both files when no teacher is waiting, and queues nothing', async () => {
    const payload = fakePayload()
    await run(payload)
    expect(file.mock.calls.map(([kind]) => kind)).toEqual(['pptx', 'pdf'])
    expect(payload.jobs.queue).not.toHaveBeenCalled()
  })

  it('renders the version it was given even when the pointer it reads is another version', async () => {
    const payload = fakePayload({ official: 8 })
    await run(payload)
    expect(file.mock.calls.map(([kind]) => kind)).toEqual(['pptx', 'pdf'])
  })
})
