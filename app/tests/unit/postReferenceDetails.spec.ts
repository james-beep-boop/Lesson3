/**
 * Issue 1192: the lesson, slide and tags on a discussion post, checked by the create hook itself and
 * never trusted from the browser. The database side is `tests/int/mostDiscussed.int.spec.ts`.
 */
import type { Field, PayloadRequest } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/rateLimit', () => ({ consumeRateLimit: async () => ({ ok: true }) }))

import { referenceData } from '../../src/components/Discussions/ReferencePicker'
import {
  rejectContentEdits,
  requireNumberedReference,
  stampReplyCreate,
  stampTopicCreate,
  TOPIC_CONTENT_FIELDS,
} from '../../src/hooks/discussions'
import { DiscussionReplies } from '../../src/collections/DiscussionReplies'
import { DiscussionTopics } from '../../src/collections/DiscussionTopics'
import { postFields } from '../../src/lib/discussions'

const lessons = [
  { number: 1, title: 'Cells', lessonId: 'bio-10-1-1' },
  { number: 2, title: 'Tissues' },
]
const planVersion = {
  id: 20,
  lessonPlan: 3,
  semver: '1.0.0',
  title: 'Plan',
  meta: { substrand_name: 'Cell Structure', substrand_id: '1.2' },
  lessons,
}
const documents: Record<string, unknown> = {
  'lesson-bundle-versions:20': planVersion,
  'deck-versions:40': {
    id: 40,
    deck: 4,
    semver: '1.0.2',
    spec: { slides: [{ title: 'Start' }, { title: 'Root hair' }, { title: '' }] },
  },
  'decks:4': { id: 4, lessonPlan: 3, lessonNumber: 1, lessonKey: null, substrandId: '1.2' },
  'lesson-plans:3': { id: 3, title: 'Plan', officialVersion: 20 },
}
const req = {
  user: { id: 7, collection: 'users', roles: [] },
  payload: {
    count: async () => ({ totalDocs: 0 }),
    findByID: async ({ collection, id }: { collection: string; id: number }) => {
      const doc = documents[`${collection}:${id}`]
      if (!doc) throw Object.assign(new Error('Not Found'), { status: 404 })
      return doc
    },
  },
} as unknown as PayloadRequest

const post = async (hook: typeof stampTopicCreate, data: Record<string, unknown>) =>
  (await hook({
    data: { submissionKey: crypto.randomUUID(), joinedAtSeq: 0, ...data },
    operation: 'create',
    req,
  } as never)) as Record<string, unknown>

describe.each([
  ['topic', stampTopicCreate],
  ['reply', stampReplyCreate],
])('a %s', (_kind, hook) => {
  it('keeps a slide the presentation version has, with the lesson read from the presentation', async () => {
    expect(await post(hook, { refDeckVersion: 40, refSlide: 3 })).toMatchObject({
      refDeckVersion: 40,
      refSlide: 3,
      refLesson: 1,
      refLessonKey: 'ares:bio-10-1-1',
      refPlan: 3,
    })
  })

  it('keeps the presentation, so the post is still about it when the version is deleted', async () => {
    expect(await post(hook, { refDeckVersion: 40, refDeck: 99 })).toMatchObject({ refDeck: 4 })
    expect(await post(hook, { refVersion: 20, refDeck: 99 })).toMatchObject({ refDeck: null })
    expect(await post(hook, { refDeck: 99 })).toMatchObject({ refDeck: null })
  })

  it.each(['2001-01-01T00:00:00Z', '2099-01-01T00:00:00Z', undefined])(
    'is dated by the server when the caller sends %s',
    async (createdAt) => {
      const before = Date.now()
      const saved = Date.parse(String((await post(hook, { createdAt })).createdAt))
      expect(saved).toBeGreaterThanOrEqual(before)
      expect(saved).toBeLessThanOrEqual(Date.now())
    },
  )

  it('never takes the lesson or its key from the client when a presentation is attached', async () => {
    const forged = { refDeckVersion: 40, refLesson: 2, refLessonKey: 'ares:forged' }
    expect(await post(hook, forged)).toMatchObject({
      refLesson: 1,
      refLessonKey: 'ares:bio-10-1-1',
      refSlide: null,
    })
  })

  it.each([0, -1, 1.5, 4, 1000, Number.NaN, 'x', '__proto__', '1', true, [1], { valueOf: 1 }])(
    'refuses slide %j, which is not a slide number that version has',
    async (refSlide) => {
      await expect(post(hook, { refDeckVersion: 40, refSlide })).rejects.toMatchObject({
        status: 400,
      })
    },
  )

  it('refuses a slide without a presentation, alone or with a lesson plan', async () => {
    for (const data of [{ refSlide: 1 }, { refVersion: 20, refSlide: 1 }]) {
      await expect(post(hook, data)).rejects.toMatchObject({ status: 400 })
    }
  })

  it('keeps a lesson of the lesson plan version, by its ARES ID or its local key', async () => {
    expect(await post(hook, { refVersion: 20, refLesson: 1 })).toMatchObject({
      refLesson: 1,
      refLessonKey: 'ares:bio-10-1-1',
    })
    expect(await post(hook, { refVersion: 20, refLesson: 2 })).toMatchObject({
      refLesson: 2,
      refLessonKey: 'legacy:[2,"Tissues"]',
    })
    expect(await post(hook, { refVersion: 20 })).toMatchObject({
      refLesson: null,
      refLessonKey: null,
    })
  })

  it('refuses a lesson the version does not have, and a lesson with nothing attached', async () => {
    for (const data of [
      { refVersion: 20, refLesson: 9 },
      { refVersion: 20, refLesson: true },
      { refVersion: 20, refLesson: [1] },
      { refLesson: 1 },
    ]) {
      await expect(post(hook, data)).rejects.toMatchObject({ status: 400 })
    }
  })
})

describe('the slide of the note a topic is posted from (issue 1478)', () => {
  const note = { id: 9, refVersion: 20, refLesson: 1, originalSlide: 8, originalVersionLabel: null }
  const find = vi.fn()
  const stamp = async (data: Record<string, unknown>, saved: unknown = note) => {
    find.mockReset().mockResolvedValue({ docs: saved ? [saved] : [] })
    const topic = (await stampTopicCreate({
      data: { submissionKey: crypto.randomUUID(), ...data },
      operation: 'create',
      req: { ...req, payload: { ...req.payload, find } },
    } as never)) as Record<string, unknown>
    return [topic.originalSlide, topic.originalVersionLabel]
  }
  const same = { noteId: 9, refVersion: 20, refLesson: 1 }
  const forged = { originalSlide: 3, originalVersionLabel: '9.9.9' }

  it('is copied from the author’s own note while the topic is about the same thing', async () => {
    expect(await stamp(same)).toEqual([8, null])
    expect(find.mock.calls[0]![0]).toMatchObject({
      collection: 'feedback-notes',
      where: { and: [{ id: { equals: 9 } }, { owner: { equals: 7 } }] },
    })
    expect(await stamp(same, { ...note, originalVersionLabel: '1.0.4' })).toEqual([8, '1.0.4'])
  })

  describe('on a presentation', () => {
    const original = documents['decks:4'] as Record<string, unknown>
    afterEach(() => {
      documents['decks:4'] = original
    })
    const onDeck = {
      ...note,
      refVersion: null,
      refDeckVersion: 40,
      refLessonKey: 'ares:bio-10-1-1',
    }
    const post40 = { noteId: 9, refDeckVersion: 40 }

    it('is copied until the teacher chooses one of its slides', async () => {
      expect(await stamp(post40, onDeck)).toEqual([8, null])
      expect(await stamp({ ...post40, refSlide: 2 }, onDeck)).toEqual([null, null])
    })

    it('is copied when the same lesson only has another number now', async () => {
      expect(await stamp(post40, { ...onDeck, refLesson: 2 })).toEqual([8, null])
    })

    it.each([
      ['another lesson', { lessonNumber: 2, lessonKey: 'legacy:[2,"Tissues"]' }],
      ['another lesson that took its number', { lessonKey: 'ares:another' }],
      ['another lesson, by number only', { lessonNumber: 9, lessonKey: null }],
    ])('is left out when the presentation is now attached to %s', async (_name, attachment) => {
      documents['decks:4'] = { ...original, ...attachment }
      expect(await stamp(post40, onDeck)).toEqual([null, null])
    })

    it('compares the numbers when neither has a key', async () => {
      documents['decks:4'] = { ...original, lessonNumber: 9 }
      const unkeyed = { ...onDeck, refLessonKey: null }
      expect(await stamp(post40, { ...unkeyed, refLesson: 9 })).toEqual([8, null])
      expect(await stamp(post40, { ...unkeyed, refLesson: 1 })).toEqual([null, null])
    })
  })

  it.each([
    ['Remove was pressed', { ...same, withoutOriginalSlide: true }, note],
    ['another lesson was chosen', { ...same, refLesson: 2 }, note],
    ['the whole lesson plan was chosen', { noteId: 9, refVersion: 20 }, note],
    ['the note is about another version', same, { ...note, refVersion: 19 }],
    ['a presentation was chosen', { noteId: 9, refDeckVersion: 40 }, note],
    ['the reference was removed', { noteId: 9 }, { ...note, refVersion: null, refLesson: null }],
    ['the note is not the author’s', same, null],
    ['there is no note', { refVersion: 20, refLesson: 1 }, note],
  ])('is left out when %s, whatever the browser sends', async (_name, data, saved) => {
    expect(await stamp({ ...data, ...forged }, saved)).toEqual([null, null])
  })

  it('ignores what the browser sends with a note too', async () => {
    expect(await stamp({ ...same, ...forged })).toEqual([8, null])
  })
})

describe('a lesson or slide that was not sent as a number', () => {
  const create = (data: unknown) =>
    requireNumberedReference({ args: { data }, operation: 'create' } as never)

  it('is refused before Payload can convert it, for topics and replies', () => {
    for (const { hooks } of [DiscussionTopics, DiscussionReplies]) {
      expect(hooks?.beforeOperation).toContain(requireNumberedReference)
    }
    for (const field of ['refLesson', 'refSlide']) {
      for (const value of ['1,2', '5abc', '1.0.2', '5', ' 5 ', '', true, [1], {}]) {
        expect(() => create({ [field]: value }), `${field} ${JSON.stringify(value)}`).toThrow(
          /as a number/,
        )
      }
    }
  })

  it('leaves numbers, empty choices and other operations alone', () => {
    for (const data of [{ refLesson: 1, refSlide: 5 }, { refSlide: null }, {}, undefined]) {
      expect(() => create(data)).not.toThrow()
    }
    expect(() =>
      requireNumberedReference({ args: { data: { refSlide: '1' } }, operation: 'read' } as never),
    ).not.toThrow()
  })
})

describe('the lesson key of a presentation, by its plan’s Official version', () => {
  const original = documents['decks:4'] as Record<string, unknown>
  afterEach(() => {
    documents['decks:4'] = original
  })
  const keyWith = async (deck: Record<string, unknown>) => {
    documents['decks:4'] = { ...original, ...deck }
    const { refLesson, refLessonKey } = await post(stampTopicCreate, { refDeckVersion: 40 })
    return [refLesson, refLessonKey]
  }

  it('follows a tracked presentation to where its lesson is now', async () => {
    expect(await keyWith({ lessonNumber: 2, lessonKey: 'ares:bio-10-1-1' })).toEqual([
      1,
      'ares:bio-10-1-1',
    ])
    // The key it was attached by, before the lesson had an ARES ID.
    expect(await keyWith({ lessonNumber: 2, lessonKey: 'legacy:[1,"Cells"]' })).toEqual([
      1,
      'ares:bio-10-1-1',
    ])
  })

  it.each(['ares:gone', 'legacy:[2,"Cells"]'])(
    'keeps %s when that lesson is gone, never the key of the lesson now at its number',
    async (lessonKey) => {
      expect(await keyWith({ lessonNumber: 2, lessonKey })).toEqual([2, lessonKey])
    },
  )

  it('has no key when an untracked presentation is not shown with the Official version', async () => {
    expect(await keyWith({ lessonNumber: 9 })).toEqual([9, null])
    expect(await keyWith({ substrandId: '7.7' })).toEqual([1, null])
  })
})

describe('tags', () => {
  const field = postFields().find((f) => 'name' in f && f.name === 'tags') as Extract<
    Field,
    { type: 'select' }
  >
  const validate = (value: unknown) =>
    (field.validate as (value: unknown, args: unknown) => unknown)(value, {
      ...field,
      req: { t: (key: string) => key },
    })

  it('allows none and up to three', () => {
    for (const tags of [undefined, null, [], ['mistake'], ['mistake', 'too-long', 'idea']]) {
      expect(validate(tags), JSON.stringify(tags)).toBe(true)
    }
  })

  it('refuses a fourth, an unknown one and a repeated one', () => {
    expect(validate(['mistake', 'unclear', 'too-long', 'idea'])).toBe('Choose at most 3 tags.')
    expect(validate(['rude'])).not.toBe(true)
    expect(validate(['idea', 'idea'])).not.toBe(true)
  })

  it.each(['mistake', '', true, 0, { 0: 'mistake' }, [['mistake']]])(
    'refuses %j, which the database would drop without an error',
    (tags) => {
      expect(validate(tags)).not.toBe(true)
    },
  )
})

it('a published post keeps its lesson, slide and tags; an unchanged copy of them is allowed', () => {
  const guard = rejectContentEdits(TOPIC_CONTENT_FIELDS) as (args: unknown) => unknown
  const originalDoc = {
    refLesson: 1,
    refSlide: 5,
    refLessonKey: 'ares:a',
    tags: ['idea'],
    refDeck: 4,
    originalSlide: 8,
    originalVersionLabel: '1.0.4',
  }
  const update = (data: Record<string, unknown>) =>
    guard({ data, operation: 'update', originalDoc })
  expect(update({ ...originalDoc, tags: ['idea'] })).toBeTruthy()
  for (const data of [
    { refLesson: 2 },
    { refSlide: 6 },
    { refLessonKey: 'ares:b' },
    { refDeck: 5 },
    { originalSlide: 9 },
    { originalSlide: null },
    { originalVersionLabel: '1.0.5' },
    { tags: [] },
    { tags: ['idea', 'mistake'] },
  ]) {
    expect(() => update(data), JSON.stringify(data)).toThrow(/cannot be edited/)
  }
})

it('the composer sends a slide only for a presentation and a lesson only for a lesson plan', () => {
  const chosen = { versionId: 8, label: 'x', lesson: 2, slide: 5, tags: ['idea' as const] }
  expect(JSON.parse(JSON.stringify(referenceData({ ...chosen, presentation: true })))).toEqual({
    refDeckVersion: 8,
    refSlide: 5,
    tags: ['idea'],
  })
  expect(JSON.parse(JSON.stringify(referenceData(chosen)))).toEqual({
    refVersion: 8,
    refLesson: 2,
    tags: ['idea'],
  })
  expect(referenceData(null)).toEqual({})
})
