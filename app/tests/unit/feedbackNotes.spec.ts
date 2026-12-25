/**
 * Notes for later (issue 1194), the rules that need no database: they check what a note is about with the
 * posts' own functions, and the pages show and count only what they should. Wire and access:
 * `tests/http/feedbackNotes.http.spec.ts`.
 */
import type { CollectionConfig, Field, Payload, PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

const hooks = vi.hoisted(() => ({
  resolveReference: vi.fn(),
  requireReferenceNumbers: vi.fn(),
}))
vi.mock('../../src/hooks/discussions', async (original) => {
  const real = await original<typeof import('../../src/hooks/discussions')>()
  hooks.resolveReference.mockImplementation(real.resolveReference)
  hooks.requireReferenceNumbers.mockImplementation(real.requireReferenceNumbers)
  return { ...real, ...hooks }
})
const forum = vi.hoisted(() => ({ on: true }))
vi.mock('../../src/lib/systemFlags', async (original) => ({
  ...(await original<typeof import('../../src/lib/systemFlags')>()),
  isForumEnabled: async () => forum.on,
}))

import { DiscussionReplies } from '../../src/collections/DiscussionReplies'
import { DiscussionTopics } from '../../src/collections/DiscussionTopics'
import { FeedbackNotes } from '../../src/collections/FeedbackNotes'
import { createNoteEndpoint, deleteNoteEndpoint } from '../../src/endpoints/feedbackNotes'
import { listNotes, noteIdsByLesson } from '../../src/lib/feedbackNotePages'
import { createFeedbackNote } from '../../src/lib/feedbackNotes'
import type { User } from '../../src/payload-types'

const user = { id: 7, collection: 'users', roles: [] } as unknown as User
const KEY = 'a'.repeat(32)

/** A payload whose lesson plan version 20 has one lesson, holding `saved` notes. `steps` is its order of work. */
function fake({ saved = [], waiting = 0 }: { saved?: object[]; waiting?: number } = {}) {
  const steps: string[] = []
  const step = <T>(name: string, result: T) => {
    steps.push(name)
    return result
  }
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) =>
    step('create', { id: 1, ...data }),
  )
  const payload = {
    find: async () => step('find', { docs: saved }),
    count: async () => step('count', { totalDocs: waiting }),
    create,
    db: {
      beginTransaction: async () => step('begin', 'tx'),
      commitTransaction: async () => step('commit', undefined),
      rollbackTransaction: async () => step('rollback', undefined),
      sessions: { tx: { db: { execute: async () => step('lock', { rows: [] }) } } },
    },
    findByID: async ({ id }: { id: number }) => {
      if (id !== 20) throw Object.assign(new Error('Not Found'), { status: 404 })
      return { id, lessonPlan: 3, semver: '1.0.0', title: 'Plan', lessons: [{ number: 1 }] }
    },
  }
  const save = (input: Record<string, unknown>) =>
    createFeedbackNote(
      { payload } as unknown as PayloadRequest,
      user,
      { clientNoteId: KEY, refVersion: 20, refLesson: 1, text: 'Too long', ...input },
      'maandalio',
    )
  return { payload: payload as unknown as Payload, create, save, steps }
}

const named = ({ fields }: CollectionConfig, name: string) =>
  fields.find((field) => 'name' in field && field.name === name) as Field & {
    validate?: unknown
    maxDepth?: number
  }

describe('the rules shared with posts', () => {
  it('uses the same field definitions and the same tag validator as topics and replies', () => {
    const shared = [
      'refVersion',
      'refDeckVersion',
      'refPlan',
      'refDeck',
      'refLesson',
      'refSlide',
      'refLessonKey',
      'tags',
      'refLabel',
    ]
    for (const collection of [DiscussionTopics, DiscussionReplies]) {
      for (const name of shared) {
        expect(named(FeedbackNotes, name), name).toEqual(named(collection, name))
      }
      expect(named(FeedbackNotes, 'tags').validate).toBeTruthy()
      expect(named(FeedbackNotes, 'tags').validate).toBe(named(collection, 'tags').validate)
    }
  })

  it('checks the lesson, slide and reference with the functions the posts use', async () => {
    const { save } = fake()
    await save({})
    expect(hooks.requireReferenceNumbers).toHaveBeenCalledOnce()
    expect(hooks.resolveReference).toHaveBeenCalledOnce()
    await expect(save({ refLesson: 2 })).rejects.toMatchObject({ status: 400 })
    await expect(save({ refLesson: '1' })).rejects.toMatchObject({ status: 400 })
  })

  it('returns ids only: every relationship is maxDepth 0', () => {
    const relationships = FeedbackNotes.fields.filter(({ type }) => type === 'relationship')
    expect(relationships.length).toBeGreaterThan(5)
    for (const field of relationships) expect(field).toMatchObject({ maxDepth: 0 })
  })
})

describe('createFeedbackNote', () => {
  it('saves only what it checked, for the given owner and source', async () => {
    const { save, create } = fake()
    const { created } = await save({ owner: 1, postedAt: 'x', deletedAt: 'x', originalSlide: 4 })
    expect(created).toBe(true)
    const { data } = create.mock.calls[0]![0]
    expect(data).toMatchObject({ owner: 7, source: 'maandalio', refPlan: 3, text: 'Too long' })
    for (const field of ['postedAt', 'deletedAt', 'originalSlide']) {
      expect(data).not.toHaveProperty(field)
    }
  })

  it('answers a repeat before any other check, even at the limit', async () => {
    const note = { id: 9, clientNoteId: KEY, deletedAt: '2026-12-01T00:00:00Z' }
    const { save, create } = fake({ saved: [note], waiting: 200 })
    expect(await save({ refVersion: 99, text: '' })).toEqual({ note, created: false })
    expect(create).not.toHaveBeenCalled()
  })

  it('looks up, counts and saves in one transaction under the lock, undone when it fails', async () => {
    const saving = fake()
    await saving.save({})
    expect(saving.steps).toEqual(['begin', 'lock', 'find', 'count', 'create', 'commit'])
    const failing = fake()
    failing.create.mockRejectedValueOnce(new Error('database down'))
    await expect(failing.save({})).rejects.toThrow('database down')
    expect(failing.steps.at(-1)).toBe('rollback')
  })

  it('takes the time received for a missing or future writtenAt, and refuses one that is not a time', async () => {
    const { save, create } = fake()
    const writtenAt = async (value: unknown) => {
      await save({ writtenAt: value })
      return Date.parse(String(create.mock.lastCall![0].data.writtenAt))
    }
    const before = Date.now()
    for (const value of [undefined, '2999-01-01T00:00:00Z']) {
      const saved = await writtenAt(value)
      expect(saved).toBeGreaterThanOrEqual(before)
      expect(saved).toBeLessThanOrEqual(Date.now())
    }
    expect(await writtenAt('2026-05-01T10:00:00Z')).toBe(Date.parse('2026-05-01T10:00:00Z'))
    for (const value of ['soon', 5, {}]) {
      await expect(save({ writtenAt: value })).rejects.toMatchObject({ status: 400 })
    }
  })

  it('refuses the 201st waiting note, an empty note, and everything while discussions are off', async () => {
    await expect(fake({ waiting: 200 }).save({})).rejects.toThrow(
      'You have 200 notes waiting. Post or delete some first.',
    )
    expect((await fake({ waiting: 199 }).save({})).created).toBe(true)
    await expect(fake().save({ text: ' ' })).rejects.toMatchObject({ status: 400 })
    expect((await fake().save({ text: ' ', tags: ['idea'] })).created).toBe(true)
    forum.on = false
    try {
      await expect(fake().save({})).rejects.toMatchObject({ status: 403 })
    } finally {
      forum.on = true
    }
  })
})

describe('a browser on another site', () => {
  const send = (
    endpoint: typeof createNoteEndpoint,
    headers: Record<string, string>,
    signedIn = true,
  ) =>
    endpoint.handler({
      user: signedIn ? user : null,
      protocol: 'http:',
      headers: new Headers({ host: 'school.local:3000', ...headers }),
      payload: { config: { serverURL: '' } },
      routeParams: { id: '1' },
    } as unknown as PayloadRequest)
  const JSON_BODY = { 'content-type': 'application/json' }

  it.each([
    ['another port of the same host', { origin: 'http://school.local:8080' }],
    ['a same-site page', { 'sec-fetch-site': 'same-site' }],
    ['a cross-site page', { 'sec-fetch-site': 'cross-site' }],
    ['a page with no origin of its own', { origin: 'null' }],
  ])('%s can neither make nor delete a note', async (_name, headers) => {
    for (const endpoint of [createNoteEndpoint, deleteNoteEndpoint]) {
      await expect(send(endpoint, { ...JSON_BODY, ...headers })).rejects.toMatchObject({
        status: 403,
      })
    }
  })

  it.each(['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', ''])(
    'a note sent as "%s" is refused, because a form can send that without asking',
    async (type) => {
      await expect(send(createNoteEndpoint, { 'content-type': type })).rejects.toMatchObject({
        status: 400,
      })
    },
  )

  it('signed out is 401 first', async () => {
    const foreign = { origin: 'http://evil.example' }
    for (const endpoint of [createNoteEndpoint, deleteNoteEndpoint]) {
      await expect(send(endpoint, foreign, false)).rejects.toMatchObject({ status: 401 })
    }
  })
})

describe('what the pages show', () => {
  it('splits waiting from posted notes, and says where a note was first written', async () => {
    const note = { writtenAt: '2026-12-01T00:00:00Z', refLabel: 'Cells · v1.0.0' }
    const { payload } = fake({
      saved: [
        { ...note, id: 1, refLesson: 3, originalSlide: 5, originalVersionLabel: '1.0.4' },
        { ...note, id: 2, postedAt: '2026-12-02T00:00:00Z', postedTopic: 12 },
        { ...note, id: 3, postedAt: '2026-12-02T00:00:00Z', postedTopic: null },
      ],
    })
    const { waiting, posted } = await listNotes(payload, user)
    expect(waiting).toMatchObject([
      { id: 1, about: 'Lesson 3', original: 'Written for slide 5 of version 1.0.4' },
    ])
    expect(posted).toMatchObject([
      { id: 2, topicId: 12, original: null },
      { id: 3, topicId: null },
    ])
  })

  it('counts a note on its own lesson when the version shown numbers it differently', () => {
    const version = {
      lessons: [
        { number: 1, title: 'New', lessonId: 'b' },
        { number: 2, title: 'Cells', lessonId: 'a' },
      ],
    } as Parameters<typeof noteIdsByLesson>[1]
    const notes = [
      { id: 1, refLesson: 1, refLessonKey: 'ares:a' },
      { id: 2, refLesson: 2, refLessonKey: 'ares:a' },
      { id: 3, refLesson: 1, refLessonKey: 'ares:gone' },
      { id: 4, refLesson: null, refLessonKey: null },
    ]
    expect([...noteIdsByLesson(notes, version)]).toEqual([[2, [1, 2]]])
  })
})
