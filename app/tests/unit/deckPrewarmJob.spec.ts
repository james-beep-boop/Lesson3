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

const { file, dropFilesWithoutIds } = vi.hoisted(() => ({
  file: vi.fn(async (_kind: 'pptx' | 'pdf') => Buffer.from('slides')),
  dropFilesWithoutIds: vi.fn(async () => {}),
}))
vi.mock('../../src/decks/renderVersion', () => ({
  deckVersionRenderer: vi.fn(async () => ({ file, dropFilesWithoutIds })),
}))

import { writeImportDeck } from '../../src/decks/importDeck'
import { storeDeckSpec } from '../../src/decks/storage'
import {
  PREWARM_AFTER_COMMIT,
  prewarmDeckArtifactsTask,
  prewarmOfficialDeck,
} from '../../src/jobs/prewarmDeckArtifacts'
import { runWithConversionSlot } from '../../src/lib/conversionLimit'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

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
    // First, so the files from before the version had document IDs leave room (issue 1201).
    expect(dropFilesWithoutIds.mock.invocationCallOrder[0]).toBeLessThan(
      file.mock.invocationCallOrder[0]!,
    )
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

  // Issue 1277: stored on purpose, so it is not a failed job or an error report.
  it.each([
    ['no title picture', { hero: { omit_art: true } }],
    ['a materials line', { slides: [{ materials_cue: 'Task GS12' }] }],
    ['column vectors', { slides: [{ blocks: [{ vectors: [{ name: 'KW', rows: ['5'] }] }] }] }],
  ])('skips a presentation with %s until the builder can draw it', async (_, fields) => {
    const payload = fakePayload({
      'deck-versions': {
        id: 7,
        deck: 3,
        createdAt: '2026-12-07T00:00:00.000Z',
        spec: storeDeckSpec(fields),
      },
    })
    await expect(run(payload)).resolves.toEqual({ output: {} })
    expect(rendered()).toEqual([])
    expect(payload.logger.error).not.toHaveBeenCalled()
    expect(payload.logger.info).toHaveBeenCalledWith(
      { deckVersionId: 7 },
      'prewarmDeckArtifacts skipped: the presentation needs a newer slide builder',
    )
  })
})

describe('the Decks hook leaves post-commit prewarms to their callers', () => {
  const hookPayload = () => ({
    db: { drizzle: { execute: vi.fn(async () => ({ rows: [] })) } },
    jobs: { queue: vi.fn(async () => ({ id: 1 })) },
    logger: { error: vi.fn() },
  })
  const move = async (context: Record<string, unknown>, user: unknown = { id: 1 }) => {
    const payload = hookPayload()
    await prewarmOfficialDeck({
      doc: { officialVersion: 8 },
      previousDoc: { officialVersion: 7 },
      req: { user, payload },
      context,
    } as never)
    return payload.jobs.queue.mock.calls.map((call) => (call as unknown[])[0])
  }

  it('queues the new Official for a signed-in write such as the admin form', async () => {
    expect(await move({})).toEqual([{ task: 'prewarmDeckArtifacts', input: { deckVersionId: 8 } }])
  })

  it.each([
    ['a caller that queues after its commit', { [PREWARM_AFTER_COMMIT]: true }, { id: 1 }],
    ['a system write with no user', {}, null],
  ])('queues nothing for %s', async (_, context, user) => {
    expect(await move(context, user)).toEqual([])
  })

  it('deck import tells the hook to skip, and leaves the request context clean', async () => {
    const updates: { collection: string; context?: Record<string, unknown> }[] = []
    const req = {
      context: {} as Record<string, unknown>,
      payload: {
        create: vi.fn(async ({ collection }: { collection: string }) => ({
          id: collection === 'decks' ? 3 : 8,
        })),
        update: vi.fn(async (args: (typeof updates)[number]) => {
          updates.push(args)
          Object.assign(req.context, args.context) // as Payload merges it
        }),
      },
    }
    const spec = { title: 'L1', raw: pilotDeckSpec(), lessonNumber: 1, artIds: new Set<string>() }
    const target = { lessonPlan: 5, subjectGrade: 2, substrandId: '1.1', lessonNumber: 1 }
    expect(await writeImportDeck(req as never, target, spec as never)).toEqual({
      deckId: 3,
      versionId: 8,
      semver: '1.0.0',
      official: true,
    })
    expect(updates.map(({ collection, context }) => [collection, context])).toEqual([
      ['decks', { [PREWARM_AFTER_COMMIT]: true }],
    ])
    expect(req.context).toEqual({})
  })
})
