/**
 * Issue 1192 against a real database: the lesson, slide and tags a post records, and what Most
 * discussed counts (`src/lib/mostDiscussed.ts`).
 *
 * ⚑ THE LOAD-BEARING CASES:
 *   - a slide row is one slide in ONE presentation version: slide 5 of two versions is two rows;
 *   - a lesson row adds up versions with the same lesson key, presentation posts included;
 *   - "Different teachers" and "Total comments" rank the same posts differently;
 *   - redacted posts never count, and a deleted account's posts add comments but no teacher.
 *
 * The Teacher has no editing access, so each version is made Official before they post about it.
 *
 * The world built in `beforeAll` (every post is about the fixture plan, so the fixture's subject
 * filters out whatever other specs left behind):
 *
 *   topic 1  teacher       presentation v1.0.2, slide 5, "mistake"
 *              replies: editor, teacher, editor (redacted)
 *   topic 2  teacher       presentation v1.0.3, slide 5
 *              replies: teacher ×3, a deleted account
 *   topic 3  subjectAdmin  lesson plan v1.0.5, lesson 1 (written two years ago)
 *   topic 4  teacher       lesson plan v1.0.6, lesson 1
 *              replies: editor (attaches lesson 1 again), editor (attaches lesson 2, "idea")
 */
import { vi } from 'vitest'

vi.hoisted(() => {
  process.env.QUERY_COUNT = '1'
})

import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import type { SearchParams } from '../../src/lib/countedLists'
import { listTopicsAbout, loadThread } from '../../src/lib/discussionPages'
import { createFeedbackNote } from '../../src/lib/feedbackNotes'
import { discussedView, readMostDiscussed, type DiscussedItem } from '../../src/lib/mostDiscussed'
import { mostDiscussedCsv } from '../../src/lib/mostDiscussedCsv'
import { countQueries } from '../../src/lib/queryCount'
import { systemFlagsForRender } from '../../src/lib/systemFlags'
import { poolDb, poolTransaction, rowsOf } from '../../src/lib/txDb'
import { lessonKeyAt } from '../../src/lib/usageCounts'
import type { DeckVersion, DiscussionReply } from '../../src/payload-types'
import { clearPostingCaps, createTopicAs, testSubmissionKey } from '../helpers/discussions'
import {
  MARK,
  minimalBundleContent,
  setForumEnabled,
  setupRoleFixture,
  withForumOff,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

let fx: RoleFixture
let payload: Payload
/** Lesson plan versions 1.0.5 and 1.0.6, each with the same two lessons. */
const plans: number[] = []
let deckId: number
/** Presentation versions 1.0.2 and 1.0.3 of lesson 1. */
const decks: number[] = []
const topics: number[] = []
const slideTotal = pilotDeckSpec().slides.length

const topic = (role: RoleKey, data: Record<string, unknown>) =>
  createTopicAs(payload, fx.users[role], data)

const reply = (role: RoleKey, topicId: number, data: Record<string, unknown> = {}) =>
  payload.create({
    collection: 'discussion-replies',
    data: {
      topic: topicId,
      body: 'A reply',
      submissionKey: testSubmissionKey(),
      joinedAtSeq: 0,
      ...data,
    } as never,
    overrideAccess: false,
    user: fx.users[role],
  }) as Promise<DiscussionReply>

/** Most discussed for the fixture's subject, all time unless `params` says otherwise. */
const read = async (params: SearchParams) =>
  (await readMostDiscussed(
    payload,
    fx.users.teacher,
    discussedView({ period: 'all', subject: String(fx.subject.id), ...params }),
  ))!
const counts = async (params: SearchParams) =>
  (await read(params)).rows.map(({ teachers, topics, replies }) => [teachers, topics, replies])

beforeAll(async () => {
  fx = await setupRoleFixture()
  payload = fx.payload
  await setForumEnabled(payload, true)
  const content = minimalBundleContent()
  const lesson = content.lessons[0]!
  for (const semver of ['1.0.5', '1.0.6']) {
    const version = await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...content,
        lessons: [lesson, { ...lesson, title: `${MARK}Lesson Two` }],
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver,
        title: `${MARK}Two lessons`,
      } as never,
    })
    plans.push(version.id)
  }
  await payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: plans[1] },
  })
  deckId = (
    await payload.create({
      collection: 'decks',
      data: {
        title: `${MARK}Lesson 1 deck`,
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: content.meta.substrand_id,
        lessonNumber: 1,
        importFingerprint: `${MARK}most-discussed`,
      },
    })
  ).id
  for (const semver of ['1.0.2', '1.0.3']) {
    const version = await payload.create({
      collection: 'deck-versions',
      data: {
        deck: deckId,
        subjectGrade: fx.subjectGrade.id,
        semver,
        author: fx.users.editor.id,
        spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
      },
    })
    decks.push(version.id)
  }

  const makeOfficial = (officialVersion: number) =>
    payload.update({ collection: 'decks', id: deckId, data: { officialVersion } })
  await makeOfficial(decks[0]!)
  const one = await topic('teacher', { refDeckVersion: decks[0], refSlide: 5, tags: ['mistake'] })
  await reply('editor', one.id)
  await reply('teacher', one.id)
  const redacted = await reply('editor', one.id)
  await makeOfficial(decks[1]!)
  const two = await topic('teacher', { refDeckVersion: decks[1], refSlide: 5 })
  for (let i = 0; i < 3; i++) await reply('teacher', two.id)
  const orphan = await reply('siteAdmin', two.id)
  const three = await topic('subjectAdmin', { refVersion: plans[0], refLesson: 1 })
  const four = await topic('teacher', { refVersion: plans[1], refLesson: 1 })
  await reply('editor', four.id, { refVersion: plans[0], refLesson: 1 })
  await reply('editor', four.id, { refVersion: plans[1], refLesson: 2, tags: ['idea'] })
  topics.push(one.id, two.id, three.id, four.id)

  const db = poolDb(payload)
  await db.execute(
    sql`UPDATE discussion_replies SET body = '', redacted_at = now() WHERE id = ${redacted.id}`,
  )
  await db.execute(sql`UPDATE discussion_replies SET author_id = NULL WHERE id = ${orphan.id}`)
  await db.execute(
    sql`UPDATE discussion_topics SET created_at = now() - interval '2 years' WHERE id = ${three.id}`,
  )
}, 120_000)

afterAll(async () => {
  if (fx) await clearPostingCaps(payload, Object.values(fx.users))
  await fx?.teardown()
})

describe('what a post records', () => {
  it('stores the slide and tags, and the lesson from the presentation, not from the client', async () => {
    const doc = await payload.findByID({
      collection: 'discussion-topics',
      id: topics[0]!,
      depth: 0,
    })
    expect(doc).toMatchObject({ refSlide: 5, refLesson: 1, refDeck: deckId, tags: ['mistake'] })
    const lessonPost = await payload.findByID({
      collection: 'discussion-topics',
      id: topics[3]!,
      depth: 0,
    })
    expect(doc.refLessonKey).toBeTruthy()
    expect(doc.refLessonKey, 'the same lesson has one key').toBe(lessonPost.refLessonKey)

    const forged = await topic('siteAdmin', {
      refDeckVersion: decks[0],
      refLesson: 2,
      refLessonKey: 'forged',
    })
    expect(forged).toMatchObject({ refLesson: 1, refLessonKey: doc.refLessonKey })
    await payload.delete({ collection: 'discussion-topics', id: forged.id })

    const thread = await loadThread(payload, fx.users.teacher, topics[0]!, undefined)
    expect(thread.opening.reference?.name).toMatch(/ · Lesson 1 · Slide 5$/)
    expect(thread.opening.tags).toEqual(['Mistake'])
  })

  it.each([
    ['a slide past the last one', () => ({ refDeckVersion: decks[0], refSlide: slideTotal + 1 })],
    ['slide 0', () => ({ refDeckVersion: decks[0], refSlide: 0 })],
    ['a slide that is not a number', () => ({ refDeckVersion: decks[0], refSlide: true })],
    ['a slide sent as text', () => ({ refDeckVersion: decks[0], refSlide: '1,2' })],
    ['a lesson sent as text', () => ({ refVersion: plans[0], refLesson: '1x' })],
    ['a slide with nothing attached', () => ({ refSlide: 1 })],
    ['a slide with a lesson plan', () => ({ refVersion: plans[0], refSlide: 1 })],
    ['a lesson the version does not have', () => ({ refVersion: plans[0], refLesson: 3 })],
    ['a fourth tag', () => ({ tags: ['mistake', 'unclear', 'too-long', 'idea'] })],
    ['an unknown tag', () => ({ tags: ['rude'] })],
    ['a tag that is not in a list', () => ({ tags: 'mistake' })],
  ])('refuses %s, in a topic and in a reply', async (_name, data) => {
    await expect(topic('siteAdmin', data())).rejects.toMatchObject({ status: 400 })
    await expect(reply('siteAdmin', topics[0]!, data())).rejects.toMatchObject({ status: 400 })
  })

  it.each(['2001-01-01T00:00:00Z', '2099-01-01T00:00:00Z'])(
    'is dated by the server, not by a caller who sends %s',
    async (createdAt) => {
      const before = Date.now()
      const posts = [
        await topic('siteAdmin', { createdAt }),
        await reply('siteAdmin', topics[2]!, { createdAt }),
      ]
      for (const post of posts) {
        expect(Math.abs(Date.parse(post.createdAt) - before)).toBeLessThan(60_000)
      }
      await payload.delete({ collection: 'discussion-topics', id: posts[0]!.id })
      await poolDb(payload).execute(sql`DELETE FROM discussion_replies WHERE id = ${posts[1]!.id}`)
    },
  )

  it('allows the last slide', async () => {
    const last = await topic('siteAdmin', { refDeckVersion: decks[0], refSlide: slideTotal })
    expect(last.refSlide).toBe(slideTotal)
    await payload.delete({ collection: 'discussion-topics', id: last.id })
  })
})

// Each count is [different teachers, topics, replies].
describe('what is counted', () => {
  it('a slide row never merges two versions, and the toggle changes the order', async () => {
    const byTeachers = await read({ level: 'slide' })
    expect(byTeachers.rows.map(({ item }) => item)).toEqual([
      { level: 'slide', deckVersion: decks[0], slide: 5 },
      { level: 'slide', deckVersion: decks[1], slide: 5 },
    ])
    // The redacted reply is not in the first row; the deleted account is a reply but not a teacher.
    expect(await counts({ level: 'slide' })).toEqual([
      [2, 1, 2],
      [1, 1, 4],
    ])
    expect(await counts({ level: 'slide', by: 'comments' })).toEqual([
      [1, 1, 4],
      [2, 1, 2],
    ])
    expect(byTeachers.rows[0]!.label).toBe(
      `${MARK}Biology · Grade 12 · ${MARK}Sub-strand · Lesson 1 · Slide 5 · v1.0.2`,
    )
  })

  it('a presentation row adds up its versions', async () => {
    const { rows } = await read({ level: 'presentation' })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      item: { level: 'presentation', deck: deckId },
      teachers: 2,
      topics: 2,
      replies: 6,
    })
  })

  it('a lesson row adds up versions with the same key, counting a post once', async () => {
    // Lesson 1: all four topics. The reply that attaches lesson 1 to a topic about lesson 1 is one
    // reply. Lesson 2: only the reply that attached it.
    expect(await counts({ level: 'lesson' })).toEqual([
      [3, 4, 8],
      [1, 0, 1],
    ])
  })

  it('a row that only a reply names points to that reply', async () => {
    const [lessonOne, lessonTwo] = (await read({ level: 'lesson' })).rows
    expect(lessonOne!.reply).toBeNull()
    expect(lessonTwo!.reply, 'the second reply in topic 4').toEqual({ topic: topics[3], seq: 2 })

    // The same thread: the first reply that names it. Another thread: no single place to open.
    const again = await reply('editor', topics[3]!, { refVersion: plans[1], refLesson: 2 })
    const elsewhere = await reply('editor', topics[2]!, { refVersion: plans[1], refLesson: 2 })
    const remove = (id: number) =>
      poolDb(payload).execute(sql`DELETE FROM discussion_replies WHERE id = ${id}`)
    const replyNow = async () => (await read({ level: 'lesson' })).rows[1]!.reply
    try {
      expect(await replyNow()).toBeNull()
      await remove(elsewhere.id)
      expect(await replyNow()).toEqual({ topic: topics[3], seq: 2 })
    } finally {
      await remove(elsewhere.id)
      await remove(again.id)
    }
  })

  it('a lesson plan row adds up every post about the plan', async () => {
    expect(await counts({ level: 'plan' })).toEqual([[3, 4, 8]])
  })

  it('a note for later is never counted, neither here nor in the usage counts', async () => {
    const teacher = fx.users.teacher
    const everyCount = async () => ({
      rows: await Promise.all(
        (['slide', 'presentation', 'lesson', 'plan'] as const).flatMap((level) => [
          counts({ level }),
          counts({ level, tag: 'mistake' }),
        ]),
      ),
      usage: rowsOf(
        await poolDb(payload).execute(
          sql`SELECT * FROM usage_counts WHERE subject_grade = ${fx.subjectGrade.id} ORDER BY id`,
        ),
      ),
    })
    const before = await everyCount()
    const { note, created } = await createFeedbackNote(
      await createLocalReq({ user: teacher }, payload),
      teacher,
      {
        clientNoteId: testSubmissionKey(),
        refDeckVersion: decks[1],
        refSlide: 5,
        tags: ['mistake'],
        text: 'A private note',
      },
      'maandalio',
    )
    expect(created).toBe(true)
    expect(note.refPlan).toBe(fx.plan.id)
    expect(await everyCount()).toEqual(before)
  })

  it('filters by the tag of each post, whatever its topic is tagged', async () => {
    expect(await counts({ level: 'slide', tag: 'mistake' })).toEqual([[1, 1, 0]])
    expect(await counts({ level: 'slide', tag: 'idea' })).toEqual([])
    // The tagged reply counts for its topic's lesson and for the one it attached; its topic does not.
    expect(await counts({ level: 'lesson', tag: 'idea' })).toEqual([
      [1, 0, 1],
      [1, 0, 1],
    ])
  })

  it('Open leaves out a Handled topic and its replies, Handled counts only those, All both', async () => {
    const db = poolDb(payload)
    const mark = (at: ReturnType<typeof sql>) =>
      db.execute(sql`UPDATE discussion_topics SET handled_at = ${at} WHERE id = ${topics[3]}`)
    await mark(sql`now()`)
    try {
      expect(await counts({ level: 'plan' }), 'Open is the default').toEqual([[3, 3, 6]])
      expect(await counts({ level: 'plan', status: 'handled' })).toEqual([[2, 1, 2]])
      expect(await counts({ level: 'plan', status: 'all' })).toEqual([[3, 4, 8]])
      // Lesson 2 is only in a reply's own reference: it follows the reply's topic.
      expect(await counts({ level: 'lesson' })).toEqual([[3, 3, 6]])
      expect(await counts({ level: 'lesson', status: 'handled' })).toEqual([
        [2, 1, 2],
        [1, 0, 1],
      ])
      const lessonTwo = (await read({ level: 'lesson', status: 'handled' })).rows[1]!
      const list = (await listTopicsAbout(payload, fx.users.teacher, lessonTwo.item, 1))!
      expect(list.label, 'named although nothing about it is open').toBe(lessonTwo.label)
      expect(list.rows).toMatchObject([{ id: topics[3], handled: true }])
    } finally {
      await mark(sql`NULL`)
    }
  })

  it('the CSV file names each row’s lesson and presentation and counts its tags', async () => {
    const file = async (level: string) =>
      (await mostDiscussedCsv(
        payload,
        fx.users.siteAdmin,
        discussedView({ level, period: 'all', subject: String(fx.subject.id) }),
        { name: 'Test School', code: 'ARES-S0001' },
      ))!
        .split('\r\n')
        .slice(1, -1)
        // Without the day, which is today's.
        .map((line) => line.replace(/\d{4}-\d\d-\d\d/, 'DAY'))
    const school = `Test School,ARES-S0001`
    const plan = `${MARK}Biology,12,${MARK}Sub-strand,`
    const lessonOne = minimalBundleContent().lessons[0]!.title
    expect(await file('slide')).toEqual([
      `${school},Slide,${plan},1,${lessonOne},,${MARK}Lesson 1 deck,v1.0.2,5,2,1,2,3,DAY,1,0,0,0,Open`,
      `${school},Slide,${plan},1,${lessonOne},,${MARK}Lesson 1 deck,v1.0.3,5,1,1,4,5,DAY,0,0,0,0,Open`,
    ])
    expect(await file('lesson')).toEqual([
      `${school},Lesson,${plan},1,${lessonOne},,,,,3,4,8,12,DAY,1,0,0,1,Open`,
      `${school},Lesson,${plan},2,${MARK}Lesson Two,,,,,1,0,1,1,DAY,0,0,0,1,Open`,
    ])
    expect(await file('plan')).toEqual([
      `${school},Lesson plan,${plan},,,,,,,3,4,8,12,DAY,1,0,0,1,Open`,
    ])
  })

  it('the CSV file keeps feedback under its own lesson after the presentation is attached to another', async () => {
    const db = poolDb(payload)
    const lessonCells = async (level: string) =>
      (await mostDiscussedCsv(
        payload,
        fx.users.siteAdmin,
        discussedView({ level, period: 'all', subject: String(fx.subject.id) }),
        { name: null, code: null },
      ))!
        .split('\r\n')
        .slice(1, -1)
        .map((line) => line.split(',').slice(7, 9))
    const lessonOne = ['1', minimalBundleContent().lessons[0]!.title]
    const [deck] = rowsOf(
      await db.execute(sql`SELECT lesson_number, lesson_key FROM decks WHERE id = ${deckId}`),
    )
    const official = await payload.findByID({
      collection: 'lesson-bundle-versions',
      id: plans[1]!,
      depth: 0,
    })
    const attach = (number: unknown, key: unknown) =>
      db.execute(
        sql`UPDATE decks SET lesson_number = ${number}, lesson_key = ${key} WHERE id = ${deckId}`,
      )
    await attach(2, lessonKeyAt(official, 2))
    try {
      expect(await lessonCells('slide')).toEqual([lessonOne, lessonOne])
      expect(await lessonCells('presentation')).toEqual([lessonOne])
      // A post written now is about lesson 2, so the presentation's posts are about two lessons.
      const later = await topic('siteAdmin', { refDeckVersion: decks[1] })
      try {
        expect(await lessonCells('presentation')).toEqual([['', '']])
        expect(await lessonCells('slide')).toEqual([lessonOne, lessonOne])
      } finally {
        await payload.delete({ collection: 'discussion-topics', id: later.id })
      }
    } finally {
      await attach(deck!.lesson_number, deck!.lesson_key)
    }
  })

  it('shows the last page for a page past the end', async () => {
    const past = await read({ level: 'lesson', page: '9' })
    expect(past).toMatchObject({ page: 1, totalPages: 1 })
    expect(past.rows).toHaveLength(2)
    const list = await listTopicsAbout(
      payload,
      fx.users.teacher,
      { level: 'plan', plan: fx.plan.id },
      9,
    )
    expect(list).toMatchObject({ page: 1, total: 4 })
    expect(list!.rows).toHaveLength(4)
  })

  it('tells the versions of a rebuilt presentation apart', async () => {
    const db = poolDb(payload)
    await db.execute(
      sql`UPDATE deck_versions SET round = 2, semver = '1.0.2' WHERE id = ${decks[1]}`,
    )
    try {
      const { rows } = await read({ level: 'slide' })
      expect(rows.map(({ label }) => label.split(' · ').at(-1))).toEqual([
        'v1.0.2',
        'v1.0.2 (rebuild 1)',
      ])
    } finally {
      await db.execute(
        sql`UPDATE deck_versions SET round = 1, semver = '1.0.3' WHERE id = ${decks[1]}`,
      )
    }
  })

  it('a lesson given an ARES ID in the same version stays one row, and so do its topics', async () => {
    const db = poolDb(payload)
    const setId = (lessonId: string | null) =>
      db.execute(sql`UPDATE lesson_bundle_versions_lessons SET lesson_id = ${lessonId}
                      WHERE _parent_id = ${plans[1]} AND _order = 1`)
    const [oldItem] = (await read({ level: 'lesson' })).rows.map(({ item }) => item)
    await setId(`${MARK}lesson-1`)
    const later = await topic('siteAdmin', { refVersion: plans[1], refLesson: 1 })
    try {
      expect(later.refLessonKey).toBe(`ares:${MARK}lesson-1`)
      const { rows } = await read({ level: 'lesson' })
      expect(rows.map(({ teachers, topics, replies }) => [teachers, topics, replies])).toEqual([
        [4, 5, 8],
        [1, 0, 1],
      ])
      for (const item of [rows[0]!.item, oldItem!]) {
        const list = (await listTopicsAbout(payload, fx.users.teacher, item, 1))!
        expect(list.rows.map(({ id }) => id).sort((a, b) => a - b)).toEqual([...topics, later.id])
        expect(list.label).toBe(rows[0]!.label)
      }
    } finally {
      await payload.delete({ collection: 'discussion-topics', id: later.id })
      await setId(null)
    }
  })

  it('filters by period, subject and grade', async () => {
    // Topic 3 was written two years ago, by the only post of its author.
    expect(await counts({ level: 'plan', period: 'year' })).toEqual([[2, 3, 8]])
    expect(await counts({ level: 'plan', grade: '12' })).toHaveLength(1)
    expect(await counts({ level: 'plan', grade: '11' })).toEqual([])
    expect(await counts({ level: 'plan', subject: '2147483647' })).toEqual([])
  })
})

it('in a holiday, this term is the term that just ended, and posts written in the holiday count', async () => {
  const db = poolDb(payload)
  /** The topics counted in the holiday, with topic `topics[2]` written at `writtenAt`. */
  const topicsCounted = async (writtenAt: string) => {
    await db.execute(
      sql`UPDATE discussion_topics SET created_at = ${writtenAt}::timestamptz WHERE id = ${topics[2]}`,
    )
    const view = discussedView({ period: 'term', subject: String(fx.subject.id) })
    const result = await readMostDiscussed(payload, fx.users.teacher, view, {
      now: new Date('2026-12-23T09:00:00Z'),
    })
    expect(result!.periodName).toBe('Term 3, 2026 and the holiday after it')
    return result!.rows.reduce((sum, row) => sum + row.topics, 0)
  }
  // Term 3 began on 24 August and ended on 23 October. The other posts here are dated by when the
  // fixture ran, so the count compares two readings: `topics[2]` counts once it is dated on or after
  // the term's first day (24 August), and not before it. Days after its last day count too.
  const withoutIt = await topicsCounted('2026-08-23T23:59:00+03:00')
  expect(await topicsCounted('2026-08-24T00:00:00+03:00')).toBe(withoutIt + 1)
  expect(await topicsCounted('2026-10-23T23:59:00+03:00')).toBe(withoutIt + 1)
  expect(await topicsCounted('2026-10-24T00:00:00+03:00')).toBe(withoutIt + 1)
  expect(await topicsCounted('2026-12-01T12:00:00+03:00')).toBe(withoutIt + 1)
  // Dated after the moment the list is read (23 December, 09:00 UTC): not counted yet.
  expect(await topicsCounted('2026-12-30T12:00:00+03:00')).toBe(withoutIt)
})

describe('the topics behind a row', () => {
  const about = async (item: DiscussedItem) =>
    (await listTopicsAbout(payload, fx.users.teacher, item, 1))!
  const ids = async (item: DiscussedItem) =>
    (await about(item)).rows.map(({ id }) => id).sort((a, b) => a - b)

  it('are the topics about it, and the topics where only a reply is', async () => {
    const slide = await about({ level: 'slide', deckVersion: decks[0]!, slide: 5 })
    expect(slide.rows.map(({ id }) => id)).toEqual([topics[0]])
    expect(slide.label).toContain('Slide 5 · v1.0.2')
    expect(await ids({ level: 'presentation', deck: deckId })).toEqual(topics.slice(0, 2))
    expect(await ids({ level: 'plan', plan: fx.plan.id })).toEqual(topics)
    const lessonTwo = (await read({ level: 'lesson' })).rows[1]!
    expect(await ids(lessonTwo.item)).toEqual([topics[3]])
  })
})

describe('the query', () => {
  it('is one statement, and one more for the lesson keys at the lesson level', async () => {
    const { queries: flags } = await countQueries(() => systemFlagsForRender(payload))
    for (const level of ['plan', 'lesson', 'presentation', 'slide']) {
      const { queries } = await countQueries(() => read({ level }))
      expect(queries - flags, level).toBe(level === 'lesson' ? 2 : 1)
    }
  })

  it.each([
    ['slide', 'ref_slide'],
    ['lesson', 'ref_lesson_key'],
  ])('at the %s level uses the index on %s', async (level, column) => {
    const execute = vi.spyOn(poolDb(payload), 'execute')
    await read({ level })
    const query = execute.mock.calls.at(-1)![0]
    execute.mockRestore()
    // Enough posts without a slide or lesson that reading the whole table is the worse plan.
    const rollback = new Error('rollback')
    let plan = ''
    await poolTransaction(payload, async (tx) => {
      await tx.execute(sql`
        INSERT INTO discussion_topics (title, body, submission_key)
        SELECT 'Filler', repeat('x', 200), 'filler-topic-' || g FROM generate_series(1, 5000) g`)
      await tx.execute(sql`
        INSERT INTO discussion_replies (topic_id, seq, body, submission_key)
        SELECT ${topics[0]}, 1000 + g, repeat('x', 200), 'filler-reply-' || g
          FROM generate_series(1, 5000) g`)
      await tx.execute(sql`ANALYZE discussion_topics`)
      await tx.execute(sql`ANALYZE discussion_replies`)
      plan = JSON.stringify(
        rowsOf(await tx.execute(sql`EXPLAIN ${query as ReturnType<typeof sql>}`)),
      )
      throw rollback
    }).catch((error) => {
      if (error !== rollback) throw error
    })
    expect(plan).toContain(`discussion_topics_${column}_idx`)
    expect(plan).toContain(`discussion_replies_${column}_idx`)
  })
})

it('a topic that is redacted or withdrawn no longer counts; its replies still do', async () => {
  const slide: DiscussedItem = { level: 'slide', deckVersion: decks[0]!, slide: 5 }
  const listed = async () =>
    (await listTopicsAbout(payload, fx.users.teacher, slide, 1))!.rows.map(({ id }) => id)
  await poolDb(payload).execute(
    sql`UPDATE discussion_topics SET body = '', redacted_at = now() WHERE id = ${topics[0]}`,
  )
  expect(await counts({ level: 'slide', by: 'teachers' })).toEqual([
    [2, 0, 2],
    [1, 1, 4],
  ])
  expect(await listed()).toEqual([topics[0]])

  // A withdrawn topic counts the same way as a redacted one (issue 1235).
  await poolDb(payload).execute(
    sql`UPDATE discussion_topics SET redacted_at = NULL, withdrawn_at = now() WHERE id = ${topics[0]}`,
  )
  expect(await counts({ level: 'slide', by: 'teachers' })).toEqual([
    [2, 0, 2],
    [1, 1, 4],
  ])
  expect(await listed()).toEqual([topics[0]])

  // With its replies withdrawn too, nothing in it counts, so the row and the list both drop it.
  await poolDb(payload).execute(
    sql`UPDATE discussion_replies SET body = '', withdrawn_at = now() WHERE topic_id = ${topics[0]}`,
  )
  expect(await counts({ level: 'slide' })).toEqual([[1, 1, 4]])
  expect(await listed()).toEqual([])
})

it('a presentation keeps the posts about a version that is deleted; its slides are gone', async () => {
  // Topic 2 is the one about v1.0.3. By now everything in topic 1 is withdrawn.
  await poolDb(payload).execute(sql`DELETE FROM deck_versions WHERE id = ${decks[1]}`)
  expect(await counts({ level: 'presentation' })).toEqual([[1, 1, 4]])
  const list = await listTopicsAbout(
    payload,
    fx.users.teacher,
    { level: 'presentation', deck: deckId },
    1,
  )
  expect(list!.rows.map(({ id }) => id)).toEqual([topics[1]])
  expect(await counts({ level: 'slide' })).toEqual([])
})

it('while the forum is off nobody gets the data, the Site Administrator included', async () => {
  await withForumOff(payload, async () => {
    for (const role of ['teacher', 'siteAdmin'] as const) {
      const user = fx.users[role]
      expect(await readMostDiscussed(payload, user, discussedView({})), role).toBeNull()
      expect(
        await listTopicsAbout(payload, user, { level: 'plan', plan: fx.plan.id }, 1),
        role,
      ).toBeNull()
    }
  })
})
