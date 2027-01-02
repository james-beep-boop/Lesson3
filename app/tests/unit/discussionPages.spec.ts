/**
 * The thread loader's error handling (`src/lib/discussionPages.ts` `loadThread`).
 *
 * ⚑ THE LOAD-BEARING CASE (GPT review 2026-10-11): only "not there" (404) and "not yours to see" (403)
 * become the page's 404. A database or programming failure must propagate, not masquerade as a missing
 * discussion — the `readBundle` convention (`nullOnNotVisible`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Payload } from 'payload'

import { listTopics, loadThread, requireForum } from '../../src/lib/discussionPages.js'
import type { User } from '../../src/payload-types.js'

const user = { id: 7, roles: [] } as unknown as User
const flags = vi.hoisted(() => ({ forumEnabled: true }))
vi.mock('../../src/lib/systemFlags', () => ({ systemFlagsForRender: async () => flags }))
beforeEach(() => {
  flags.forumEnabled = true
})

const payloadWhoseTopicRead = (failure: unknown) =>
  ({
    findByID: vi.fn(async () => {
      throw failure
    }),
    find: vi.fn(async () => ({ docs: [] })),
  }) as unknown as Payload

describe('loadThread', () => {
  it.each([404, 403])('turns a %s into the page’s not-found', async (status) => {
    const failure = Object.assign(new Error('nope'), { status })
    await expect(
      loadThread(payloadWhoseTopicRead(failure), user, 1, undefined),
    ).rejects.toMatchObject({
      digest: expect.stringContaining('404'),
    })
  })

  it('lets a real failure through', async () => {
    const failure = new Error('connection terminated unexpectedly')
    await expect(loadThread(payloadWhoseTopicRead(failure), user, 1, undefined)).rejects.toBe(
      failure,
    )
  })

  it('moderation while off skips the inaccessible participation read', async () => {
    const find = vi.fn(async () => {
      throw new Error('No participation read allowed')
    })
    const payload = {
      findByID: async () => ({ id: 1, title: 'Topic', body: 'Text', lastSeq: 0 }),
      find,
    } as unknown as Payload
    const result = await loadThread(payload, user, 1, undefined, false)
    expect(result.lastReadSeq).toBeNull()
    expect(result.page).toBe(1)
    expect(find).not.toHaveBeenCalled()
  })
})

describe("the viewer's own posts (issue 1235)", () => {
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
  const removed = '2026-12-24T09:00:00Z'
  /** A thread by the viewer with one reply, each changed as given. */
  const load = async (topic: object, reply: object = {}, forumEnabled = true) => {
    const payload = {
      findByID: async () => ({
        id: 1,
        title: 'Topic',
        body: 'Text',
        author: 7,
        createdAt: minutesAgo(1),
        lastSeq: 1,
        ...topic,
      }),
      find: async ({ collection }: { collection: string }) => ({
        docs:
          collection === 'discussion-replies'
            ? [{ id: 2, seq: 1, body: 'Reply', author: 8, createdAt: minutesAgo(1), ...reply }]
            : [],
      }),
    } as unknown as Payload
    return loadThread(payload, user, 1, undefined, forumEnabled)
  }

  it('can be edited for 15 minutes and withdrawn after that; nobody else’s can', async () => {
    const fresh = await load({})
    expect(fresh.opening.own!.editMsLeft).toBeGreaterThan(13 * 60_000)
    expect(fresh.replies[0].own).toBeNull()
    const late = await load({ createdAt: minutesAgo(16), editedAt: removed })
    expect(late.opening.own).toEqual({ editMsLeft: 0, editedAt: removed })
    expect((await load({ author: null })).opening.own).toBeNull()
    expect((await load({}, { author: 7 })).replies[0].own!.editMsLeft).toBeGreaterThan(0)
  })

  it('offers nothing while the forum is off, or once nothing is left to change', async () => {
    expect((await load({}, {}, false)).opening.own).toBeNull()
    expect((await load({ withdrawnAt: removed })).opening.own).toBeNull()
    expect((await load({}, { author: 7, redactedAt: removed })).replies[0].own).toBeNull()
    // The administrator removed only the text: the title can still be withdrawn, not edited.
    expect((await load({ redactedAt: removed })).opening.own!.editMsLeft).toBe(0)
  })

  it('names who removed the text, and marks an edited post that is still shown', async () => {
    const withdrawn = await load({ withdrawnAt: removed, editedAt: removed, title: '', body: '' })
    expect(withdrawn).toMatchObject({
      title: null,
      titleWithdrawn: true,
      opening: { body: null, withdrawn: true, edited: false },
    })
    const both = await load({ withdrawnAt: removed, redactedAt: removed })
    expect(both.opening).toMatchObject({ body: null, withdrawn: false })
    expect(both.titleWithdrawn).toBe(true)
    expect((await load({ editedAt: removed })).opening).toMatchObject({
      body: 'Text',
      edited: true,
    })
  })
})

describe('forum page gate', () => {
  const payload = {} as Payload
  const admin = { ...user, roles: ['siteAdmin'] } as User

  it('permits a signed-in read while on', async () => {
    expect(await requireForum(payload, user)).toBe(true)
  })

  it('refuses ordinary users while off', async () => {
    flags.forumEnabled = false
    await expect(requireForum(payload, user)).rejects.toMatchObject({
      digest: expect.stringContaining('404'),
    })
  })

  it('admits only the administrator moderation view while off', async () => {
    flags.forumEnabled = false
    expect(await requireForum(payload, admin)).toBe(false)
    // /discuss/new never supplies the moderation exception.
    await expect(requireForum(payload)).rejects.toMatchObject({
      digest: expect.stringContaining('404'),
    })
  })
})

describe('what a post is about', () => {
  const plan = (id: number, name: string, grade: number) => ({
    id,
    title: `Plan ${id}`,
    subjectGrade: { id: id + 10, grade, subject: { id: id + 20, name } },
  })
  const about = (id: number, data: Record<string, unknown>) => ({ id, title: `T${id}`, ...data })
  const topics = [
    about(1, { refLabel: 'Moments of Equilibrium · v1.0.1', refPlan: 3, refLesson: 1 }),
    about(2, {
      refLabel: 'Cells · Lesson 2 presentation (1.0.2)',
      refPlan: 4,
      refLesson: 2,
      refSlide: 5,
      tags: ['unclear', 'mistake'],
    }),
    about(3, { refLabel: 'Cells · v1.0.0', refPlan: 4 }),
    about(4, { refLabel: 'A plan since deleted · v1.0.0', refPlan: null }),
    about(5, {}),
  ]

  it('names the subject, plan, lesson and slide on each row, with one read for all the plans', async () => {
    flags.forumEnabled = false // no unread markers, which are read from the database directly
    const find = vi.fn(
      async (args: { collection: string; where: { pinnedAt?: { exists: boolean } } }) => ({
        docs:
          args.collection === 'lesson-plans'
            ? [plan(3, 'Physics', 10), plan(4, 'Biology', 12)]
            : args.where.pinnedAt?.exists
              ? []
              : topics,
        totalPages: 1,
      }),
    )
    const { rows } = await listTopics({ find } as unknown as Payload, user, 1)
    expect(rows.map((row) => row.about)).toEqual([
      'Physics · Grade 10 · Moments of Equilibrium · Lesson 1',
      'Biology · Grade 12 · Cells · Lesson 2 · Slide 5',
      'Biology · Grade 12 · Cells',
      'A plan since deleted',
      null,
    ])
    expect(rows.map((row) => row.tags)).toEqual([[], ['Mistake', 'Unclear'], [], [], []])
    const planReads = find.mock.calls.filter(([args]) => args.collection === 'lesson-plans')
    expect(planReads).toHaveLength(1)
    expect(planReads[0][0]).toMatchObject({
      where: { id: { in: [3, 4] } },
      overrideAccess: false,
      user,
    })
  })

  it('finds the plan through the version when a post does not record it, as the reader', async () => {
    flags.forumEnabled = false
    const posts = [
      about(1, { refLabel: 'Moments of Equilibrium · v1.0.1', refVersion: 7, refLesson: 3 }),
      about(2, {
        refLabel: 'Cells · Lesson 2 presentation (1.0.2)',
        refDeckVersion: 40,
        refSlide: 3,
      }),
      // Its presentation version was deleted; the presentation is still there.
      about(3, { refLabel: 'Cells · Lesson 2 presentation (1.0.1)', refDeck: 5 }),
      about(4, { refVersion: 7 }),
      // No stored label either: the lesson is the presentation's, whether or not the plan is recorded.
      about(5, { refDeckVersion: 40, refSlide: 3 }),
      about(6, { refDeckVersion: 40, refPlan: 4 }),
      about(7, { refDeck: 5 }),
      about(8, {}),
    ]
    const found: Record<string, unknown[]> = {
      'lesson-plans': [plan(3, 'Physics', 10), plan(4, 'Biology', 12)],
      'lesson-bundle-versions': [{ id: 7, lessonPlan: 3 }],
      'deck-versions': [{ id: 40, deck: 5 }],
      decks: [{ id: 5, lessonPlan: 4, lessonNumber: 2 }],
    }
    const find = vi.fn(
      async (args: { collection: string; where: { pinnedAt?: { exists: boolean } } }) => ({
        docs: found[args.collection] ?? (args.where.pinnedAt?.exists ? [] : posts),
        totalPages: 1,
      }),
    )
    const { rows } = await listTopics({ find } as unknown as Payload, user, 1)
    expect(rows.map((row) => row.about)).toEqual([
      'Physics · Grade 10 · Moments of Equilibrium · Lesson 3',
      'Biology · Grade 12 · Cells · Lesson 2 · Slide 3',
      'Biology · Grade 12 · Cells · Lesson 2',
      'Physics · Grade 10 · Plan 3', // no stored label: the plan's own title
      'Biology · Grade 12 · Plan 4 · Lesson 2 · Slide 3',
      'Biology · Grade 12 · Plan 4 · Lesson 2',
      'Biology · Grade 12 · Plan 4 · Lesson 2',
      null,
    ])
    for (const [args] of find.mock.calls)
      expect(args).toMatchObject({ overrideAccess: false, user })
  })

  describe('a version the system lookup and the reader see differently', () => {
    const posts = [
      about(1, { refLabel: 'Moments of Equilibrium · v1.0.1', refVersion: 7, refLesson: 3 }),
      about(2, { refLabel: 'Cells · Lesson 2 presentation (1.0.2)', refDeckVersion: 40 }),
      about(3, { refVersion: 7 }),
      about(4, { refDeckVersion: 40, refSlide: 3 }),
    ]
    /** The labels when the reader, or only the system, can find the two versions. */
    const labels = async (seenBy: 'reader' | 'system', officialVersion: number | null) => {
      flags.forumEnabled = false
      const versions: Record<string, unknown[]> = {
        'lesson-bundle-versions': [{ id: 7, lessonPlan: 3 }],
        'deck-versions': [{ id: 40, deck: 5 }],
      }
      const found: Record<string, unknown[]> = {
        'lesson-plans': [
          { ...plan(3, 'Physics', 10), officialVersion },
          { ...plan(4, 'Biology', 12), officialVersion },
        ],
        decks: [{ id: 5, lessonPlan: 4, lessonNumber: 2, officialVersion }],
      }
      const find = async (args: {
        collection: string
        overrideAccess: boolean
        where: { pinnedAt?: { exists: boolean } }
      }) => {
        const stored = versions[args.collection]
        if (stored) return { docs: args.overrideAccess === (seenBy === 'system') ? stored : [] }
        const docs = found[args.collection] ?? (args.where.pinnedAt?.exists ? [] : posts)
        return { docs, totalPages: 1 }
      }
      const { rows } = await listTopics({ find } as unknown as Payload, user, 1)
      return rows.map((row) => row.about)
    }
    const full = [
      'Physics · Grade 10 · Moments of Equilibrium · Lesson 3',
      'Biology · Grade 12 · Cells · Lesson 2',
      'Physics · Grade 10 · Plan 3',
      'Biology · Grade 12 · Plan 4 · Lesson 2 · Slide 3',
    ]

    it('names a replaced version’s subject and grade for a reader who can open it', async () => {
      expect(await labels('reader', 99)).toEqual(full)
    })

    it('names a working copy’s when its link opens the Official version instead', async () => {
      expect(await labels('system', 99)).toEqual(full)
    })

    it('does not name a working copy’s when its link is withheld', async () => {
      expect(await labels('system', null)).toEqual([
        'Moments of Equilibrium · Lesson 3',
        'Cells · Lesson 2',
        'A lesson version',
        'A presentation · Slide 3',
      ])
    })
  })

  it('frames a post with the same label as its row, its kind and its version', async () => {
    const found: Record<string, unknown[]> = {
      'lesson-plans': [plan(3, 'Physics', 10)],
      'lesson-bundle-versions': [{ id: 7, lessonPlan: 3, sourceVersion: null }],
      // The version and its plan were deleted, which leaves only the label.
      'discussion-replies': [{ ...topics[1], seq: 1, body: 'Reply', refPlan: null }],
    }
    const payload = {
      findByID: async () => ({ ...topics[0], refVersion: 7, body: 'Text', lastSeq: 1 }),
      find: async ({ collection }: { collection: string }) => ({ docs: found[collection] ?? [] }),
    } as unknown as Payload
    const { opening, replies } = await loadThread(payload, user, 1, undefined)
    expect(opening.reference).toEqual({
      label: 'Moments of Equilibrium · v1.0.1',
      name: 'Physics · Grade 10 · Moments of Equilibrium · Lesson 1',
      detail: 'Lesson plan · Version 1.0.1',
      lessonHref: '/lessons/3?version=7',
      compareHref: null,
    })
    expect(replies[0].reference).toMatchObject({
      name: 'Cells · Lesson 2 · Slide 5',
      detail: 'Presentation · Version 1.0.2',
      lessonHref: null,
      presentation: true,
    })
    expect(replies[0].tags).toEqual(['Mistake', 'Unclear'])
  })

  it('says which slide a topic was written for, beside its version', async () => {
    const detail = async (original: Record<string, unknown>) => {
      const payload = {
        findByID: async () => ({ ...topics[0], refVersion: 7, lastSeq: 0, ...original }),
        find: async () => ({ docs: [] }),
      } as unknown as Payload
      return (await loadThread(payload, user, 1, undefined)).opening.reference?.detail
    }
    expect(await detail({ originalSlide: 8 })).toBe(
      'Lesson plan · Version 1.0.1 · Written for slide 8',
    )
    expect(await detail({ originalSlide: 8, originalVersionLabel: '1.0.4' })).toBe(
      'Lesson plan · Version 1.0.1 · Written for slide 8 of version 1.0.4',
    )
    expect(await detail({ originalSlide: null })).toBe('Lesson plan · Version 1.0.1')
  })
})
