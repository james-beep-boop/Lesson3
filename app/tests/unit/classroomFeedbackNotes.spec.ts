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
}))
vi.mock('../../src/lib/systemFlags', async (original) => ({
  ...(await original<typeof import('../../src/lib/systemFlags')>()),
  isForumEnabled: async () => mocks.forumOn,
}))
vi.mock('../../src/lib/classroomContent', () => ({
  readClassroomUnits: async () => mocks.units,
  readClassroomDecks: async () => mocks.decks,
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
  slidesBeforeOwn,
} from '../../src/endpoints/classroomFeedbackNotes'
import { aresResourceLinksToRows } from '../../src/ingest/resourceLinks'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const LESSON = 'ARES-L-ABCDEF01'
const DECK_VERSION = 30
const PLAN_VERSION = 20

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
  writtenAt: '2026-05-01T08:00:00.000Z',
}
const lessonNote = {
  ...slideNote,
  about: 'lesson',
  presentationVersion: undefined,
  slide: undefined,
}

/** What the fake database holds; a test changes what it needs. */
type World = {
  saved: object[]
  waiting: number
  found: { id: number; replacedAt?: string } | null
  readable: boolean
  account: object | null
  createFails?: Error
}
const world = (extra: Partial<World> = {}): World => ({
  saved: [],
  waiting: 0,
  found: { id: DECK_VERSION },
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
    find: async ({ collection }: { collection: string }) => ({
      docs: collection === 'feedback-notes' ? state.saved : state.found ? [state.found] : [],
    }),
    create,
    count: async () => ({ totalDocs: state.waiting }),
    findByID: async ({ collection, overrideAccess }: Record<string, unknown>) => {
      if (collection === 'users') return state.account
      if (!overrideAccess) return state.readable ? { id: 1 } : null
      return {
        lessons: [
          { number: 1, lessonId: LESSON, resourceLinks: [{ video: { direct_url: 'http://x' } }] },
        ],
      }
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
  mocks.spec = { slides: Array(14).fill({}), safety: { rules: [] } }
  const unit = {
    plan: { id: 3 },
    version: { id: PLAN_VERSION },
    lessons: [{ lessonId: LESSON, number: 1 }],
  }
  mocks.units = [unit]
  mocks.decks = [{ unit, deck: { id: 5, lessonNumber: 1 } }]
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
        expect(slidesBeforeOwn(spec, { resourceLinks })).toBe(first)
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
  ])('says that %s is wrong', async (field, body) => {
    const answer = await send(body)
    expect(answer.body).toEqual({ error: 'invalid', field })
    expect(answer.status).toBe(400)
    expect(answer.create).not.toHaveBeenCalled()
  })

  it.each<[number, string, Partial<World>]>([
    [409, 'version_gone', { found: null }],
    [409, 'version_gone', { found: { id: DECK_VERSION, replacedAt: '2026-05-01T00:00:00Z' } }],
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
