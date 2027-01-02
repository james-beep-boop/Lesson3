/**
 * Notes for later over the wire (issue 1194):
 *
 *   POST   /api/feedback-notes          make a note, repeats answered by `clientNoteId`
 *   GET    /api/feedback-notes[/:id]    your own only
 *   DELETE /api/feedback-notes/:id      your own only; the row stays, emptied
 *   POST   /api/discussion-topics       { noteId } posts a note
 *   GET    /api/discussion-topics/nav-state   `waitingNotes`: how many of your own are waiting
 */
import { sql } from '@payloadcms/db-postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import { sqlIdList } from '../../src/lib/txDb'
import type { DeckVersion, FeedbackNote } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import { clearPostingCaps, testSubmissionKey } from '../helpers/discussions'
import {
  MARK,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

let fx: RoleFixture
const tokens: Partial<Record<RoleKey, string>> = {}
/** An Official presentation of the fixture plan's lesson 1, which the Teacher can read. */
let deckVersionId: number
const slideTotal = pilotDeckSpec().slides.length

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  as?: RoleKey,
  body?: unknown,
) {
  const res = await fetch(url(path), {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(as ? { Authorization: `JWT ${tokens[as]}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  let parsed: { doc?: FeedbackNote & { id: number }; docs?: FeedbackNote[]; totalDocs?: number } =
    {}
  try {
    parsed = JSON.parse(text)
  } catch {
    // not JSON: `text` still carries it
  }
  return { status: res.status, body: parsed, text }
}

const noteBody = (extra: Record<string, unknown> = {}) => ({
  clientNoteId: testSubmissionKey(),
  refDeckVersion: deckVersionId,
  refSlide: 2,
  text: 'The label points at the wrong part.',
  ...extra,
})
const makeNote = (extra: Record<string, unknown> = {}, as: RoleKey = 'teacher') =>
  call('POST', '/api/feedback-notes', as, noteBody(extra))
/** Make a note as `as` and return it (asserting the 201). */
async function madeNote(extra: Record<string, unknown> = {}, as: RoleKey = 'teacher') {
  const res = await makeNote(extra, as)
  expect(res.status, res.text).toBe(201)
  return res.body.doc!
}
const postTopic = (extra: Record<string, unknown>, as: RoleKey = 'teacher') =>
  call('POST', '/api/discussion-topics', as, {
    title: `${MARK}From a note`,
    body: 'Opening post',
    submissionKey: testSubmissionKey(),
    ...extra,
  })
/** The stored row, whatever the API shows of it. */
const stored = (id: number) =>
  fx.payload.findByID({ collection: 'feedback-notes', id, depth: 0, overrideAccess: true })
const topicsFrom = async (title: string) =>
  (await fx.payload.count({ collection: 'discussion-topics', where: { title: { equals: title } } }))
    .totalDocs

beforeAll(async () => {
  fx = await setupRoleFixture()
  await setForumEnabled(fx.payload, true)
  for (const role of ['teacher', 'editor', 'siteAdmin'] as const) {
    tokens[role] = await login(fx.users[role].email, fx.password)
  }
  const { id: deck } = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK}Lesson 1 deck`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: '99.1',
      lessonNumber: 1,
      importFingerprint: `${MARK}feedback-notes`,
    },
  })
  deckVersionId = (
    await fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.2',
        spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
      },
    })
  ).id
  await fx.payload.update({
    collection: 'decks',
    id: deck,
    data: { officialVersion: deckVersionId },
  })
}, 60_000)

afterEach(async () => {
  await setForumEnabled(fx.payload, true)
  // One statement: the limit test leaves 200 rows.
  const owners = sqlIdList(Object.values(fx.users).map(({ id }) => id))
  await drizzleOf(fx.payload).execute(sql`DELETE FROM feedback_notes WHERE owner_id IN (${owners})`)
})

afterAll(async () => {
  if (!fx) return
  await clearPostingCaps(fx.payload, Object.values(fx.users))
  await fx.teardown()
})

describe('making a note', () => {
  it('signed out → 401 on every route, whether or not the note exists', async () => {
    const note = await madeNote()
    const one = `/api/feedback-notes/${note.id}`
    const bulk = `/api/feedback-notes?where[id][equals]=${note.id}`
    for (const [method, path, body] of [
      ['POST', '/api/feedback-notes', noteBody()],
      ['GET', '/api/feedback-notes', undefined],
      ['GET', '/api/feedback-notes/count', undefined],
      ['GET', one, undefined],
      ['GET', '/api/feedback-notes/2147483647', undefined],
      ['PATCH', one, { text: 'x' }],
      ['PATCH', bulk, { text: 'x' }],
      ['DELETE', one, undefined],
      ['DELETE', bulk, undefined],
      ['POST', `${one}/duplicate`, {}],
    ] as const) {
      expect((await call(method, path, undefined, body)).status, `${method} ${path}`).toBe(401)
    }
    expect((await stored(note.id)).deletedAt).toBeNull()
  })

  it('a page on another port or site cannot save or delete with the sign-in cookie', async () => {
    const note = await madeNote()
    const { protocol, hostname, origin } = new URL(url('/api/feedback-notes'))
    const send = (method: string, path: string, headers: Record<string, string>) =>
      fetch(url(path), {
        method,
        headers: { Cookie: `payload-token=${tokens.teacher}`, ...headers },
        ...(method === 'POST' ? { body: JSON.stringify(noteBody()) } : {}),
      })
    const json = { 'Content-Type': 'application/json' }
    for (const from of [`${protocol}//${hostname}:9999`, 'https://evil.example', 'null']) {
      const headers = { ...json, Origin: from }
      // 401 when the sign-in cookie is already refused, 403 from the endpoint's own check.
      const made = await send('POST', '/api/feedback-notes', headers)
      expect([401, 403], from).toContain(made.status)
      const deleted = await send('DELETE', `/api/feedback-notes/${note.id}`, headers)
      expect([401, 403], from).toContain(deleted.status)
    }
    const plain = await send('POST', '/api/feedback-notes', {
      'Content-Type': 'text/plain',
      Origin: origin,
    })
    expect(plain.status).toBe(400)
    expect((await call('GET', '/api/feedback-notes', 'teacher')).body.totalDocs).toBe(1)
    const own = await send('POST', '/api/feedback-notes', { ...json, Origin: origin })
    expect(own.status).toBe(201)
  })

  it('a Teacher without editing access makes one, and the server writes the rest', async () => {
    const before = Date.now()
    const note = await madeNote({
      tags: ['mistake'],
      owner: fx.users.siteAdmin.id,
      source: 'classroom-manager',
      postedAt: '2026-01-01T00:00:00Z',
      deletedAt: '2026-01-01T00:00:00Z',
      originalSlide: 9,
      refPlan: 1,
      refLesson: 7,
      refLessonKey: 'forged',
    })
    expect(note).toMatchObject({
      owner: fx.users.teacher.id,
      source: 'maandalio',
      refDeckVersion: deckVersionId,
      refSlide: 2,
      refLesson: 1,
      refPlan: fx.plan.id,
      tags: ['mistake'],
    })
    expect(note.refLessonKey).not.toBe('forged')
    const row = await stored(note.id)
    expect([row.postedAt, row.deletedAt, row.originalSlide]).toEqual([null, null, null])
    expect(Date.parse(row.writtenAt)).toBeGreaterThanOrEqual(before)
  })

  it('keeps a past writtenAt, and saves a future one with the time received', async () => {
    const past = '2026-03-02T08:30:00.000Z'
    expect((await madeNote({ writtenAt: past })).writtenAt).toBe(past)
    const before = Date.now()
    const future = await madeNote({ writtenAt: new Date(before + 86_400_000 * 400).toISOString() })
    expect(Date.parse(future.writtenAt)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(future.writtenAt)).toBeLessThanOrEqual(Date.now())
  })

  it('a repeated clientNoteId returns the same note with 200 and saves nothing new', async () => {
    const clientNoteId = testSubmissionKey()
    const first = await madeNote({ clientNoteId })
    const again = await makeNote({ clientNoteId, text: 'Something else' })
    expect(again.status).toBe(200)
    expect(again.body.doc).toMatchObject({ id: first.id, text: first.text })
    const own = await call('GET', '/api/feedback-notes', 'teacher')
    expect(own.body.totalDocs).toBe(1)
    // The key is the owner's: a colleague may use the same one.
    expect((await madeNote({ clientNoteId }, 'editor')).id).not.toBe(first.id)
  })

  it('five copies arriving at once save one note', async () => {
    const clientNoteId = testSubmissionKey()
    const all = await Promise.all(Array.from({ length: 5 }, () => makeNote({ clientNoteId })))
    expect(all.map(({ status }) => status).sort()).toEqual([200, 200, 200, 200, 201])
    expect(new Set(all.map(({ body }) => body.doc!.id)).size).toBe(1)
  })

  it.each([
    ['a slide the version does not have', () => ({ refSlide: slideTotal + 1 })],
    ['a slide sent as text', () => ({ refSlide: '2' })],
    ['a slide of a lesson plan', () => ({ refDeckVersion: undefined, refVersion: fx.version.id })],
    ['both a lesson plan and a presentation', () => ({ refVersion: fx.version.id })],
    ['neither', () => ({ refDeckVersion: undefined, refSlide: undefined })],
    ['a version that does not exist', () => ({ refDeckVersion: 2_147_483_647 })],
    ['neither text nor a tag', () => ({ text: '  ', tags: [] })],
    ['501 characters', () => ({ text: 'x'.repeat(501) })],
    ['an unknown tag', () => ({ tags: ['spam'] })],
    ['four tags', () => ({ tags: ['mistake', 'unclear', 'too-long', 'idea'] })],
    ['no clientNoteId', () => ({ clientNoteId: undefined })],
    ['a short clientNoteId', () => ({ clientNoteId: 'short' })],
    ['a writtenAt that is not a time', () => ({ writtenAt: 'yesterday' })],
  ])('refuses %s with 400 and saves nothing', async (_name, extra) => {
    const res = await makeNote(extra())
    expect(res.status, res.text).toBe(400)
    expect((await call('GET', '/api/feedback-notes', 'teacher')).body.totalDocs).toBe(0)
  })

  it('saves arriving together never pass the limit, and copies of the last note all get it', async () => {
    const waiting = (count: number) =>
      drizzleOf(fx.payload).execute(sql`
        INSERT INTO feedback_notes (owner_id, client_note_id, text, written_at, source)
        SELECT ${fx.users.teacher.id}, 'race-test-padding-' || gen_random_uuid(), 'x', now(), 'maandalio'
          FROM generate_series(1, ${count}::int) n`)
    const statuses = (all: { status: number }[]) => all.map(({ status }) => status).sort()
    await waiting(198)
    const clientNoteId = testSubmissionKey()
    // 198 waiting: five copies of one note take place 199, and only one of five others takes 200.
    const copies = Array.from({ length: 5 }, () => makeNote({ clientNoteId }))
    expect(statuses(await Promise.all(copies))).toEqual([200, 200, 200, 200, 201])
    const others = Array.from({ length: 5 }, () => makeNote())
    expect(statuses(await Promise.all(others))).toEqual([201, 400, 400, 400, 400])
    // Copies of the very note that reaches the limit are answered, not refused.
    await fx.payload.delete({
      collection: 'feedback-notes',
      where: { clientNoteId: { equals: clientNoteId } },
    })
    const last = Array.from({ length: 5 }, () => makeNote({ clientNoteId }))
    expect(statuses(await Promise.all(last))).toEqual([200, 200, 200, 200, 201])
    expect((await call('GET', '/api/feedback-notes', 'teacher')).body.totalDocs).toBe(200)
  })

  it('refuses the 201st waiting note; deleting or posting one makes room', async () => {
    await drizzleOf(fx.payload).execute(sql`
      INSERT INTO feedback_notes (owner_id, client_note_id, text, written_at, source)
      SELECT ${fx.users.teacher.id}, 'cap-test-padding-' || n, 'x', now(), 'maandalio'
        FROM generate_series(1, 199) n`)
    const last = await madeNote()
    const refused = await makeNote()
    expect(refused.status).toBe(400)
    expect(refused.text).toContain('You have 200 notes waiting. Post or delete some first.')
    // A repeat of a saved note is still answered.
    expect((await makeNote({ clientNoteId: last.clientNoteId })).status).toBe(200)

    expect((await call('DELETE', `/api/feedback-notes/${last.id}`, 'teacher')).status).toBe(200)
    const room = await madeNote()
    expect((await makeNote()).status).toBe(400)
    expect((await postTopic({ noteId: room.id })).status).toBe(201)
    await madeNote()
  })
})

describe('privacy', () => {
  it.each(['editor', 'siteAdmin'] as const)(
    'another user (%s) cannot see, read or delete it',
    async (role) => {
      const note = await madeNote()
      const path = `/api/feedback-notes/${note.id}`
      expect((await call('GET', path, role)).status).toBe(404)
      expect((await call('DELETE', path, role)).status).toBe(404)
      expect((await call('GET', '/api/feedback-notes', role)).body.docs).toEqual([])
      expect((await stored(note.id)).deletedAt).toBeNull()
      expect((await call('GET', path, 'teacher')).status).toBe(200)
    },
  )

  it('returns ids only under ?depth=2', async () => {
    const note = await madeNote()
    const res = await call('GET', `/api/feedback-notes/${note.id}?depth=2`, 'teacher')
    expect(res.body).toMatchObject({ owner: fx.users.teacher.id, refDeckVersion: deckVersionId })
    expect(res.text).not.toContain(fx.users.teacher.email)
  })

  it('refuses every update, bulk delete and duplicate, for the owner and a Site Administrator', async () => {
    const note = await madeNote()
    const path = `/api/feedback-notes/${note.id}`
    const bulk = `/api/feedback-notes?where[id][equals]=${note.id}`
    for (const role of ['teacher', 'siteAdmin'] as const) {
      expect((await call('PATCH', path, role, { text: 'Changed' })).status).toBe(403)
      expect((await call('PATCH', bulk, role, { text: 'x' })).status).toBe(403)
      expect((await call('DELETE', bulk, role)).status).toBe(403)
    }
    expect((await call('POST', `${path}/duplicate`, 'teacher', {})).status).toBe(403)
    expect((await stored(note.id)).text).toBe(note.text)
  })
})

describe('deleting a note', () => {
  it('empties the row but keeps its key, so a late repeat returns it deleted', async () => {
    const note = await madeNote({ tags: ['idea'] })
    const path = `/api/feedback-notes/${note.id}`
    expect((await call('DELETE', path, 'teacher')).status).toBe(200)
    const emptied = {
      owner: fx.users.teacher.id,
      clientNoteId: note.clientNoteId,
      text: null,
      tags: [],
      refDeckVersion: null,
      refDeck: null,
      refPlan: null,
      refLesson: null,
      refSlide: null,
      refLessonKey: null,
      refLabel: null,
    }
    expect(await stored(note.id)).toMatchObject(emptied)
    expect((await call('GET', path, 'teacher')).status).toBe(404)
    expect((await call('GET', '/api/feedback-notes', 'teacher')).body.docs).toEqual([])
    expect((await call('DELETE', path, 'teacher')).status).toBe(404)

    const again = await makeNote({ clientNoteId: note.clientNoteId })
    expect(again.status).toBe(200)
    expect(again.body.doc).toMatchObject({ id: note.id, ...emptied })
    expect(again.body.doc!.deletedAt).toBeTruthy()
    expect((await call('GET', path, 'teacher')).status).toBe(404)
  })
})

describe('posting a note to the forum', () => {
  it('marks it posted with the topic, and a late repeat returns the posted note', async () => {
    const note = await madeNote()
    const topic = await postTopic({ noteId: note.id, refDeckVersion: deckVersionId, refSlide: 2 })
    expect(topic.status, topic.text).toBe(201)
    const read = await call('GET', `/api/feedback-notes/${note.id}`, 'teacher')
    expect(read.body).toMatchObject({ postedTopic: topic.body.doc!.id })
    const again = await makeNote({ clientNoteId: note.clientNoteId })
    expect(again.status).toBe(200)
    expect(again.body.doc).toMatchObject({ id: note.id, postedTopic: topic.body.doc!.id })
  })

  it("refuses someone else's note, a deleted one and one already posted, with no topic", async () => {
    const title = `${MARK}Refused note`
    const theirs = await madeNote({}, 'editor')
    const gone = await madeNote()
    await call('DELETE', `/api/feedback-notes/${gone.id}`, 'teacher')
    const posted = await madeNote()
    const first = await postTopic({ noteId: posted.id })
    expect(first.status, first.text).toBe(201)
    for (const noteId of [theirs.id, gone.id, posted.id, 2_147_483_647, 1.5, 0]) {
      expect((await postTopic({ title, noteId })).status, String(noteId)).toBe(400)
    }
    expect(await topicsFrom(title)).toBe(0)
    expect((await stored(theirs.id)).postedAt).toBeNull()
    expect((await stored(posted.id)).postedTopic).toBe(first.body.doc!.id)
  })

  it('two tabs posting one note make one topic', async () => {
    const title = `${MARK}Two tabs`
    const note = await madeNote()
    const both = await Promise.all([
      postTopic({ title, noteId: note.id }),
      postTopic({ title, noteId: note.id }),
    ])
    expect(both.map(({ status }) => status).sort()).toEqual([201, 400])
    expect(await topicsFrom(title)).toBe(1)
  })

  it('stays posted when its topic is deleted', async () => {
    const note = await madeNote()
    const topic = await postTopic({ noteId: note.id })
    const removed = `/api/discussion-topics/${topic.body.doc!.id}/delete`
    expect((await call('POST', removed, 'siteAdmin')).status).toBe(200)
    const row = await stored(note.id)
    expect(row.postedTopic).toBeNull()
    expect(row.postedAt).toBeTruthy()
    expect((await postTopic({ noteId: note.id })).status).toBe(400)
  })
})

describe('the number waiting, in nav-state', () => {
  const navState = (as?: RoleKey) => call('GET', '/api/discussion-topics/nav-state', as)
  const waiting = async (as: RoleKey) => {
    const res = await navState(as)
    expect(res.status, res.text).toBe(200)
    return (res.body as { waitingNotes?: number }).waitingNotes
  }

  it('signed out → 401, with no number', async () => {
    await madeNote()
    const res = await navState()
    expect(res.status).toBe(401)
    expect(res.text).not.toContain('waitingNotes')
  })

  it('counts only your own, for a Site Administrator too', async () => {
    for (let n = 0; n < 3; n++) await madeNote()
    await madeNote({}, 'editor')
    expect(await waiting('teacher')).toBe(3)
    expect(await waiting('editor')).toBe(1)
    expect(await waiting('siteAdmin')).toBe(0)
  })

  it('leaves out posted and deleted notes', async () => {
    const [posted, deleted] = [await madeNote(), await madeNote(), await madeNote()]
    expect(await waiting('teacher')).toBe(3)
    expect((await postTopic({ noteId: posted!.id })).status).toBe(201)
    expect(await waiting('teacher')).toBe(2)
    expect((await call('DELETE', `/api/feedback-notes/${deleted!.id}`, 'teacher')).status).toBe(200)
    expect(await waiting('teacher')).toBe(1)
  })

  it('is 0 while Discussions are off, and comes back with them', async () => {
    await madeNote()
    await setForumEnabled(fx.payload, false)
    expect(await waiting('teacher')).toBe(0)
    await setForumEnabled(fx.payload, true)
    expect(await waiting('teacher')).toBe(1)
  })
})

it('the off switch refuses and hides notes, for a Site Administrator too', async () => {
  const notes = {
    teacher: await madeNote(),
    siteAdmin: await madeNote({}, 'siteAdmin'),
  }
  await setForumEnabled(fx.payload, false)
  for (const role of ['teacher', 'siteAdmin'] as const) {
    const path = `/api/feedback-notes/${notes[role].id}`
    expect((await makeNote({}, role)).status).toBe(403)
    expect((await call('GET', path, role)).status).toBe(403)
    expect((await call('GET', '/api/feedback-notes', role)).status).toBe(403)
    expect((await call('DELETE', path, role)).status).toBe(403)
  }
  expect((await stored(notes.teacher.id)).deletedAt).toBeNull()
})
