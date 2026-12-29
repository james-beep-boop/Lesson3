/**
 * A note for later from Classroom Navigator (issue 1294, contract §6a), the parts that need no database:
 * turning a PowerPoint slide number into Content Manager's, checked against the real builder, and the
 * contract's answer to each refusal. Wire, access and the choice of version:
 * `tests/http/classroomFeedbackNotes.http.spec.ts`.
 */
import type { PayloadRequest } from 'payload'
import { ValidationError } from 'payload'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  forumOn: true,
  units: [] as unknown[],
  decks: [] as unknown[],
  spec: {} as Record<string, unknown>,
  /** What happened, in order: the locks taken, the caller read again, the version looked up. */
  steps: [] as string[],
  held: {} as Record<string, unknown[]>,
  everOfficial: [] as number[],
}))
vi.mock('../../src/lib/txDb', async (original) => ({
  ...(await original<typeof import('../../src/lib/txDb')>()),
  lockUserForReference: async (_req: unknown, id: number) => mocks.steps.push(`lock user ${id}`),
  lockRows: async (_req: unknown, table: string, ids: number[]) =>
    mocks.steps.push(`lock ${table} ${ids.join()}`),
}))
vi.mock('../../src/lib/deletedItems', async (original) => ({
  ...(await original<typeof import('../../src/lib/deletedItems')>()),
  heldVersions: async (_req: unknown, series: { versions: string }) =>
    mocks.held[series.versions] ?? [],
}))
vi.mock('../../src/lib/officialHistory', async (original) => ({
  ...(await original<typeof import('../../src/lib/officialHistory')>()),
  everOfficialIds: async () => mocks.everOfficial,
}))
vi.mock('../../src/lib/systemFlags', async (original) => ({
  ...(await original<typeof import('../../src/lib/systemFlags')>()),
  isForumEnabled: async () => mocks.forumOn,
}))
vi.mock('../../src/lib/classroomContent', () => ({
  readClassroomUnits: async () => mocks.units,
  readClassroomDecks: async () => mocks.decks,
  readOfficialDecks: async () => mocks.decks,
}))
vi.mock('../../src/decks/renderVersion', () => ({
  storedDeckInputs: async () => ({ spec: mocks.spec }),
}))
vi.mock('../../src/hooks/discussions', async (original) => ({
  ...(await original<typeof import('../../src/hooks/discussions')>()),
  resolveReference: async (_req: unknown, about: object) => about,
}))

import { buildDeckWithReport } from '../../src/decks'
import rawBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import {
  classroomFeedbackNotesEndpoint,
  hasResourcesSlide,
  slidesBeforeOwn,
} from '../../src/endpoints/classroomFeedbackNotes'
import { aresResourceLinksToRows } from '../../src/ingest/resourceLinks'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const LESSON = 'ARES-L-ABCDEF01'
const DECK_VERSION = 30
const PLAN_VERSION = 20

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()

const user = {
  id: 7,
  collection: 'users',
  _verified: true,
  roles: [],
  _sid: 'here',
  sessions: [{ id: 'here' }],
}
const slideNote = {
  noteId: 'a'.repeat(32),
  about: 'slide',
  presentationVersion: '1.0.4',
  slide: 8,
  text: 'The arrows point the wrong way.',
  writtenAt: daysAgo(5),
}
const lessonNote = {
  ...slideNote,
  about: 'lesson',
  presentationVersion: undefined,
  slide: undefined,
}

/** A lesson plan version of the lesson, with the ARES resources slide in its PowerPoint or without. */
const planVersion = (resources: boolean, extra: object = {}) => ({
  createdAt: daysAgo(40),
  lessons: [
    {
      number: 1,
      lessonId: LESSON,
      resourceLinks: [{ video: resources ? { direct_url: 'http://x' } : null }],
    },
  ],
  ...extra,
})

/** What the fake database holds; a test changes what it needs. */
type World = {
  saved: object[]
  waiting: number
  found: { id: number; createdAt: string; round?: number; replacedAt?: string } | null
  /** The presentation's and lesson plan's current round. */
  round: number
  /** When the lesson plan's Official version last changed. */
  officialChangedAt: string | null
  planVersions: Record<number, object>
  exactDeck?: object
  readable: boolean
  account: object | null
  createFails?: Error
}
const world = (extra: Partial<World> = {}): World => ({
  saved: [],
  waiting: 0,
  found: { id: DECK_VERSION, createdAt: daysAgo(10) },
  round: 1,
  officialChangedAt: daysAgo(20),
  planVersions: { [PLAN_VERSION]: planVersion(true) },
  readable: true,
  account: user,
  ...extra,
})

function fake(state: World) {
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    if (state.createFails) throw state.createFails
    return { id: 1, createdAt: '2026-05-02T09:00:00.000Z', ...data }
  })
  const payload = {
    config: { serverURL: '' },
    find: async ({ collection, where }: { collection: string; where: unknown }) => {
      if (collection === 'feedback-notes') return { docs: state.saved }
      if (collection === 'decks') return { docs: [{ id: 5 }, { id: 6 }] }
      if (collection === 'lesson-bundle-versions' && 'id' in (where as object)) {
        const { in: ids } = (where as { id: { in: number[] } }).id
        return { docs: ids.map((id) => state.planVersions[id]) }
      }
      mocks.steps.push(`find ${collection}`)
      return { docs: state.found ? [state.found] : [] }
    },
    create,
    count: async () => ({ totalDocs: state.waiting }),
    findByID: async ({ collection, id, overrideAccess, select }: Record<string, unknown>) => {
      if (collection === 'users') {
        mocks.steps.push('read the caller')
        return state.account
      }
      if (collection === 'lesson-plans' || collection === 'decks') {
        return { round: state.round, officialChangedAt: state.officialChangedAt }
      }
      if (!overrideAccess) {
        if (!state.readable) return null
        if (select && 'replacedAt' in (select as object)) {
          return collection === 'deck-versions' ? state.exactDeck : state.planVersions[Number(id)]
        }
        return { id: 1 }
      }
      return planVersion(true)
    },
    db: {
      beginTransaction: async () => 'tx',
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      sessions: { tx: { db: { execute: async () => ({ rows: [] }) } } },
    },
  }
  return { payload, create }
}

async function send(
  body: unknown,
  state: Partial<World> = {},
  headers: Record<string, string> = {},
) {
  const { payload, create } = fake(world(state))
  const request = new Request('http://school.test:3001/x', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  const req = Object.assign(request, {
    payload,
    user: structuredClone(user),
    routeParams: { lessonId: LESSON },
    context: {},
    protocol: 'http:',
  }) as unknown as PayloadRequest
  const res = await classroomFeedbackNotesEndpoint.handler(req)
  return { status: res.status, body: await res.json(), headers: res.headers, create }
}

beforeEach(() => {
  mocks.forumOn = true
  mocks.steps = []
  mocks.held = {}
  mocks.everOfficial = [PLAN_VERSION]
  mocks.spec = { slides: Array(14).fill({}), safety: { rules: [] } }
  const unit = {
    plan: { id: 3, subjectGrade: 9 },
    version: { id: PLAN_VERSION },
    lessons: [{ lessonId: LESSON, number: 1 }],
  }
  mocks.units = [unit]
  mocks.decks = [{ unit, deck: { id: 5, lessonNumber: 1, lessonKey: `ares:${LESSON}` } }]
})

describe('PowerPoint slide numbers', () => {
  it('counts the slides before the presentation’s own as the builder writes them', async () => {
    vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
    try {
      const bundle = withAresIds(rawBundle)
      const bare = structuredClone(bundle)
      for (const phase of Object.values(bare.LESSONS[0]!.resourceLinks)) {
        Object.assign(phase, { video: null, reading: null })
      }
      const plain = pilotDeckSpec()
      const safe = {
        ...plain,
        safety: { ...plain.safety, title: 'Stay safe', rules: ['Wash your hands.'] },
      }
      for (const [data, spec, expected] of [
        [bundle, plain, 6],
        [bundle, safe, 7],
        [bare, plain, 5],
        [bare, safe, 6],
      ] as const) {
        const { report } = await buildDeckWithReport(spec, data, 1)
        const first = report.slides.findIndex((kind) => kind.startsWith('phase'))
        expect(first).toBe(expected)
        const resourceLinks = aresResourceLinksToRows(data.LESSONS[0]!.resourceLinks) as never
        const version = { lessons: [{ lessonId: LESSON, resourceLinks }] }
        expect(slidesBeforeOwn(spec, hasResourcesSlide(version, LESSON)!)).toBe(first)
        // One more after them: the summary.
        expect(report.slides).toHaveLength(first + spec.slides.length + 1)
      }
    } finally {
      vi.unstubAllEnvs()
    }
  }, 60_000)

  it.each([
    [7, 1],
    [8, 2],
    [20, 14],
  ])('saves PowerPoint slide %i as slide %i of the presentation', async (slide, refSlide) => {
    const { status, create } = await send({ ...slideNote, slide })
    expect(status).toBe(201)
    const { data } = create.mock.calls[0]![0]
    expect(data).toMatchObject({ refDeckVersion: DECK_VERSION, refSlide })
    expect(data).not.toHaveProperty('originalSlide')
  })

  it.each([1, 6, 21])('keeps the number of slide %i, which the builder adds', async (slide) => {
    const { status, create } = await send({ ...slideNote, slide })
    expect(status).toBe(201)
    const { data } = create.mock.calls[0]![0]
    expect(data).toMatchObject({
      refDeckVersion: DECK_VERSION,
      originalVersionLabel: '1.0.4',
      originalSlide: slide,
    })
    expect(data).not.toHaveProperty('refSlide')
  })
})

describe('the lesson plan the PowerPoint was built with', () => {
  /** Slide 7 is the presentation's first slide with the resources slide, and its second without it. */
  const slide7 = { ...slideNote, slide: 7 }
  const changed = { officialChangedAt: daysAgo(2) }
  const gone = { status: 409, body: { error: 'version_gone' } }
  const OLDER = 19

  it('is the one Official then, not a newer one that added the resources slide', async () => {
    // Today's Official was made after the note was written, so only the older one can have been shown.
    mocks.everOfficial = [OLDER]
    const { status, create } = await send(slide7, {
      ...changed,
      planVersions: { [PLAN_VERSION]: planVersion(true), [OLDER]: planVersion(false) },
    })
    expect(status).toBe(201)
    expect(create.mock.calls[0]![0].data).toMatchObject({ refSlide: 2 })
  })

  it.each([
    ['before the note was written', daysAgo(7)],
    ['after it', daysAgo(2)],
    ['at a time that was not recorded', null],
  ])('is not certain when versions that differ changed places %s', async (_when, at) => {
    mocks.everOfficial = [OLDER, PLAN_VERSION]
    const answer = await send(slide7, {
      officialChangedAt: at,
      planVersions: { [PLAN_VERSION]: planVersion(true), [OLDER]: planVersion(false) },
    })
    expect(answer).toMatchObject(gone)
    expect(answer.create).not.toHaveBeenCalled()
  })

  it('may since have been deleted', async () => {
    const plans = (extra: object) => {
      mocks.held = { 'lesson-bundle-versions': [planVersion(false, extra)] }
      return send(slide7, changed)
    }
    expect(await plans({ wasOfficial: true })).toMatchObject(gone)
    // Never shown: it was not Official, or was made after the note.
    expect((await plans({ wasOfficial: false })).status).toBe(201)
    expect((await plans({ wasOfficial: true, createdAt: daysAgo(1) })).status).toBe(201)
    // Deleted so long ago that nothing remembers it.
    mocks.held = {}
    const old = { ...slide7, writtenAt: daysAgo(400) }
    expect(await send(old, changed)).toMatchObject(gone)
    expect((await send(old, { officialChangedAt: daysAgo(500) })).status).toBe(201)
  })

  it('is today’s when the presentation version is newer than the last change', async () => {
    mocks.everOfficial = [OLDER, PLAN_VERSION]
    const { status, create } = await send(slide7, {
      planVersions: { [PLAN_VERSION]: planVersion(true), [OLDER]: planVersion(false) },
    })
    expect(status).toBe(201)
    expect(create.mock.calls[0]![0].data).toMatchObject({ refSlide: 1 })
  })

  it('is not certain when none is known, but ignores one without the lesson', async () => {
    mocks.everOfficial = []
    expect(await send(slide7, changed)).toMatchObject(gone)
    mocks.everOfficial = [OLDER, PLAN_VERSION]
    const planVersions = { [PLAN_VERSION]: planVersion(true), [OLDER]: { lessons: [] } }
    expect((await send(slide7, { ...changed, planVersions })).status).toBe(201)
  })
})

describe('an exact slide reference', () => {
  const note = {
    ...slideNote,
    presentationVersionId: DECK_VERSION,
    lessonPlanVersionId: PLAN_VERSION,
  }
  const gone = { status: 409, body: { error: 'version_gone' } }
  const shown = () => ({
    id: DECK_VERSION,
    deck: 5,
    semver: note.presentationVersion,
    spec: mocks.spec,
  })
  const exactPlan = planVersion(false, { lessonPlan: 3 })

  it('takes resources from the named plan even when Official layouts disagree', async () => {
    mocks.everOfficial = [PLAN_VERSION, PLAN_VERSION + 1]
    const answer = await send(note, {
      exactDeck: shown(),
      officialChangedAt: daysAgo(2),
      planVersions: {
        [PLAN_VERSION]: exactPlan,
        [PLAN_VERSION + 1]: planVersion(true),
      },
    })
    expect(answer.status).toBe(201)
    expect(answer.create.mock.calls[0]![0].data).toMatchObject({
      refDeckVersion: DECK_VERSION,
      refSlide: 3,
    })
  })

  it('refuses a layout from another plan or one without the presentation’s lesson', async () => {
    for (const plan of [
      planVersion(false, { lessonPlan: 4 }),
      { ...exactPlan, lessons: [{ number: 1, lessonId: 'ARES-L-00000002' }] },
    ]) {
      const answer = await send(note, {
        exactDeck: shown(),
        planVersions: { [PLAN_VERSION]: plan },
      })
      expect(answer).toMatchObject(gone)
      expect(answer.create).not.toHaveBeenCalled()
    }
  })

  it('refuses a presentation whose stored slide layout cannot be read', async () => {
    const answer = await send(note, {
      exactDeck: { ...shown(), spec: {} },
      planVersions: { [PLAN_VERSION]: exactPlan },
    })
    expect(answer).toMatchObject(gone)
    expect(answer.create).not.toHaveBeenCalled()
  })
})

describe('a version number used again', () => {
  const lesson = { ...lessonNote, lessonPlanVersion: '1.0.4' }
  it.each([
    ['presentation', slideNote, 'deck-versions'],
    ['lesson plan', lesson, 'lesson-bundle-versions'],
  ])('is gone when the newer %s with it was deleted', async (_name, note, versions) => {
    const hold = (createdAt: string, semver = '1.0.4') => {
      mocks.held = { [versions]: [{ ...planVersion(true), createdAt, semver }] }
      return send(note)
    }
    expect(await hold(daysAgo(6))).toMatchObject({ status: 409, body: { error: 'version_gone' } })
    // Older than the one found, made after the note, or another number.
    expect((await hold(daysAgo(11))).status).toBe(201)
    expect((await hold(daysAgo(1))).status).toBe(201)
    expect((await hold(daysAgo(6), '1.0.5')).status).toBe(201)
  })

  it('is gone in an older round once a deleted newer one would be forgotten', async () => {
    const found = { id: DECK_VERSION, createdAt: daysAgo(500), round: 1 }
    const state = { found, officialChangedAt: daysAgo(600) }
    const old = { ...slideNote, writtenAt: daysAgo(400) }
    expect(await send(old, { ...state, round: 2 })).toMatchObject({ status: 409 })
    expect((await send(old, { ...state, round: 1 })).status).toBe(201)
    expect((await send(slideNote, { ...state, round: 2 })).status).toBe(201)
  })
})

describe('waiting for another change', () => {
  it('locks the person, the plan and its presentations before anything is looked up', async () => {
    expect((await send(slideNote)).status).toBe(201)
    const plan = ['lock user 7', 'lock lesson_plans 3']
    expect(mocks.steps).toEqual([
      ...plan,
      'lock decks 5,6',
      'read the caller',
      'find deck-versions',
    ])
    mocks.steps = []
    expect((await send({ ...lessonNote, lessonPlanVersion: '1.0.4' })).status).toBe(201)
    expect(mocks.steps).toEqual([...plan, 'read the caller', 'find lesson-bundle-versions'])
  })

  it('takes a time in the future as the time the request arrived, not when its turn came', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-10T08:00:00.000Z') })
    try {
      const sent = send({ ...lessonNote, writtenAt: '2027-03-01T00:00:00.000Z' })
      vi.setSystemTime(new Date('2027-02-10T08:00:30.000Z'))
      const { status, create } = await sent
      expect(status).toBe(201)
      expect(create.mock.calls[0]![0].data.writtenAt).toBe('2027-02-10T08:00:00.000Z')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the answers of the contract', () => {
  it('saves for the signed-in teacher, and answers with the note and when it was saved', async () => {
    const { status, body, headers, create } = await send({ ...slideNote, owner: 1, source: 'x' })
    expect(status).toBe(201)
    expect(body).toEqual({ noteId: slideNote.noteId, savedAt: '2026-05-02T09:00:00.000Z' })
    expect(headers.get('cache-control')).toBe('no-store')
    expect(create.mock.calls[0]![0].data).toMatchObject({ owner: 7, source: 'classroom-manager' })
  })

  it('answers a repeat before anything about the note is checked', async () => {
    mocks.units = mocks.decks = []
    const saved = [{ clientNoteId: slideNote.noteId, createdAt: '2026-05-01T08:00:01.000Z' }]
    const { status, body, create } = await send(
      { noteId: slideNote.noteId },
      { saved, waiting: 200, found: null, account: null },
    )
    expect(status).toBe(200)
    expect(body).toEqual({ noteId: slideNote.noteId, savedAt: '2026-05-01T08:00:01.000Z' })
    expect(create).not.toHaveBeenCalled()
  })

  it.each<[string, unknown]>([
    ['noteId', {}],
    ['noteId', 'not json'],
    ['noteId', 'null'],
    ['noteId', { ...slideNote, noteId: 'short' }],
    ['about', { ...slideNote, about: undefined }],
    ['about', { ...slideNote, about: 'deck' }],
    ['presentationVersion', { ...slideNote, presentationVersion: undefined }],
    ['presentationVersion', { ...slideNote, presentationVersion: 1 }],
    ['presentationVersion', { ...slideNote, presentationVersion: '1.0' }],
    ['slide', { ...slideNote, slide: undefined }],
    ['slide', { ...slideNote, slide: '8' }],
    ['slide', { ...slideNote, slide: 0 }],
    ['slide', { ...slideNote, slide: 1.5 }],
    ['slide', { ...slideNote, slide: 22 }],
    ['lessonPlanVersion', { ...lessonNote, lessonPlanVersion: 'latest' }],
    ['originalPresentationVersion', { ...lessonNote, originalPresentationVersion: 'x' }],
    ['originalSlide', { ...lessonNote, originalSlide: -1 }],
    ['writtenAt', { ...slideNote, writtenAt: undefined }],
    ['writtenAt', { ...slideNote, writtenAt: null }],
    ['writtenAt', { ...slideNote, writtenAt: 'yesterday' }],
    ['text', { ...slideNote, text: 5 }],
    ['text', { ...slideNote, text: ' ' }],
    ['text', { ...slideNote, text: 'x'.repeat(20_000) }],
    // The limit is on the text as sent, spaces at either end included.
    ['text', { ...slideNote, text: 'x'.repeat(501) }],
    ['text', { ...slideNote, text: `${'x'.repeat(500)} ` }],
    ['text', { ...lessonNote, text: `\n${'x'.repeat(500)}` }],
    ['text', { ...slideNote, text: ' '.repeat(501), tags: ['idea'] }],
  ])('says that %s is wrong', async (field, body) => {
    const answer = await send(body)
    expect(answer.body).toEqual({ error: 'invalid', field })
    expect(answer.status).toBe(400)
    expect(answer.create).not.toHaveBeenCalled()
  })

  it.each<[number, string, Partial<World>]>([
    [409, 'version_gone', { found: null }],
    [
      409,
      'version_gone',
      { found: { id: DECK_VERSION, createdAt: daysAgo(10), replacedAt: daysAgo(1) } },
    ],
    [409, 'version_gone', { readable: false }],
    [409, 'too_many_notes', { waiting: 200 }],
    [401, 'not_signed_in', { account: { ...user, signInDisabled: true } }],
    [401, 'not_signed_in', { account: { ...user, sessions: [] } }],
  ])('answers %i %s and saves nothing', async (status, error, state) => {
    const answer = await send(slideNote, state)
    expect([answer.status, answer.body]).toEqual([status, { error }])
    expect(answer.create).not.toHaveBeenCalled()
  })

  it('answers notes_off, not_found, and a refusal to another port', async () => {
    mocks.forumOn = false
    expect(await send(slideNote)).toMatchObject({ status: 403, body: { error: 'notes_off' } })
    mocks.forumOn = true
    const other = { origin: 'http://school.test:9999' }
    expect(await send(slideNote, {}, other)).toMatchObject({
      status: 403,
      body: { error: 'forbidden' },
    })
    mocks.decks = []
    expect(await send(slideNote)).toMatchObject({ status: 404, body: { error: 'not_found' } })
    mocks.units = []
    expect(await send(lessonNote)).toMatchObject({ status: 404, body: { error: 'not_found' } })
  })

  it('names the field the collection refused, and leaves a fault to be a 500', async () => {
    const refused = new ValidationError({
      errors: [{ path: 'tags', message: 'This field is not valid.' }],
    })
    expect(await send(slideNote, { createFails: refused })).toMatchObject({
      status: 400,
      body: { error: 'invalid', field: 'tags' },
    })
    const fault = send(slideNote, { createFails: new Error('database down') })
    await expect(fault).rejects.toThrow('database down')
  })
})
