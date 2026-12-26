/**
 * Notes for later from Classroom Navigator, over the wire (issue 1294; contract
 * docs/CLASSROOM-MANAGER-API.md §6a): every answer of the contract's table, and the note in its owner's
 * list. Sent as Classroom Navigator's server sends it, with only the sign-in cookie.
 *
 * The school key, which needs the server-only port, is in `classroomKey.http.spec.ts`. This app runs
 * with `SERVER_URL` empty; the same call under an HTTPS `SERVER_URL` is in
 * `tests/int/classroomServerCalls.int.spec.ts`.
 *
 * ⚑ ONE NUMBER, TWO VERSIONS. The lesson plan has two versions 2.0.0 and its presentation two 1.0.0, one of
 * each made in March and one in June, as after a new ARES release (issue 770). The June ones are Official.
 */
import { sql } from '@payloadcms/db-postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { rawToBundle } from '../../src/ingest/toBundle'
import { sqlIdList } from '../../src/lib/txDb'
import type { FeedbackNote, User } from '../../src/payload-types'
import { clearLoginTargetBudget, drizzleOf } from '../helpers/db'
import { clearPostingCaps, testSubmissionKey } from '../helpers/discussions'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { HTTP_BASE, login, url } from '../helpers/httpWire'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const BEFORE = '2026-02-01T08:00:00.000Z'
const MARCH = '2026-03-01T08:00:00.000Z'
const APRIL = '2026-04-01T08:00:00.000Z'
const JUNE = '2026-06-01T08:00:00.000Z'
const JULY = '2026-07-01T08:00:00.000Z'

const raw = { ...withAresIds(pilotBundle), FINAL_EXPLANATION: {}, SUMMARY_TABLE: {} }
const lessonId = raw.LESSONS[0]!.lessonId
const withoutDeck = raw.LESSONS[1]!.lessonId
/** The pilot's PowerPoint: title, two teacher slides, resources, unit map, goals, its own, summary. */
const own = pilotDeckSpec().slides.length
const FIRST = 7
const SUMMARY = FIRST + own

const ROLES = ['teacher', 'editor', 'subjectAdmin', 'siteAdmin'] as const
type Role = (typeof ROLES)[number]
let fx: RoleFixture
let mustChoose: User
const tokens = {} as Record<Role | 'mustChoose', string>
const plan = { march: 0, june: 0 }
const deck = { march: 0, june: 0 }

const pathOf = (lesson: string) => `/api/v1/classroom/lessons/${lesson}/feedback-notes`
const cookie = (as: keyof typeof tokens) => ({ Cookie: `payload-token=${tokens[as]}` })

/** What Classroom Navigator sends for PowerPoint slide 8, the presentation's own second slide. */
const slideNote = (extra: Record<string, unknown> = {}) => ({
  noteId: testSubmissionKey(),
  about: 'slide',
  presentationVersion: '1.0.0',
  slide: FIRST + 1,
  tags: ['unclear'],
  text: `${MARK}The arrows point the wrong way.`,
  writtenAt: JULY,
  ...extra,
})
const lessonNote = (extra: Record<string, unknown> = {}) =>
  slideNote({ about: 'lesson', presentationVersion: undefined, slide: undefined, ...extra })

async function send(
  body: unknown,
  { as = 'teacher', lesson = lessonId, headers = {} }: SendOptions = {},
) {
  const res = await fetch(url(pathOf(lesson)), {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(as ? cookie(as) : {}), ...headers },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  expect(res.headers.get('cache-control'), text).toContain('no-store')
  return { status: res.status, body: JSON.parse(text) as Record<string, unknown> }
}
type SendOptions = {
  as?: keyof typeof tokens | null
  lesson?: string
  headers?: Record<string, string>
}

const refused = (status: number, error: string) => ({ status, body: { error } })
const invalid = (field: string) => ({ status: 400, body: { error: 'invalid', field } })

async function stored(noteId: unknown, owner: User = fx.users.teacher) {
  const { docs } = await fx.payload.find({
    collection: 'feedback-notes',
    where: {
      and: [{ clientNoteId: { equals: String(noteId) } }, { owner: { equals: owner.id } }],
    },
    depth: 0,
    overrideAccess: true,
  })
  return docs
}
const countOf = async (owner: User = fx.users.teacher) =>
  (
    await fx.payload.count({
      collection: 'feedback-notes',
      where: { owner: { equals: owner.id } },
    })
  ).totalDocs

/** Send a note, expect it saved, and return its row. */
async function saved(body: ReturnType<typeof slideNote>, as: Role = 'teacher') {
  const res = await send(body, { as })
  expect(res, JSON.stringify(res.body)).toMatchObject({ status: 201 })
  const [note, ...others] = await stored(body.noteId, fx.users[as])
  expect(others).toEqual([])
  expect(res.body).toEqual({ noteId: body.noteId, savedAt: note!.createdAt })
  return note!
}

const page = async (path: string, as: Role = 'teacher') => {
  const res = await fetch(url(path), { headers: cookie(as) })
  expect(res.status, path).toBe(200)
  return res.text()
}
const post = (note: FeedbackNote) =>
  fetch(url('/api/discussion-topics'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `JWT ${tokens.teacher}` },
    body: JSON.stringify({
      title: `${MARK}From a note`,
      body: 'Opening post',
      submissionKey: testSubmissionKey(),
      noteId: note.id,
      refVersion: note.refVersion ?? undefined,
      refDeckVersion: note.refDeckVersion ?? undefined,
      refLesson: note.refVersion ? note.refLesson : undefined,
      refSlide: note.refSlide ?? undefined,
    }),
  })

/** Give a version its date, in SQL because a saved version cannot be changed. */
const dated = (table: 'lesson_bundle_versions' | 'deck_versions', id: number, at: string) =>
  drizzleOf(fx.payload).execute(
    sql`UPDATE ${sql.identifier(table)} SET created_at = ${at}::timestamptz WHERE id = ${id}`,
  )

async function planVersion(lessons: typeof raw.LESSONS, round: number, at: string) {
  const { id } = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...rawToBundle({
        ...raw,
        META: { ...raw.META, titleDoc: `${MARK}Classroom plan` },
        LESSONS: lessons,
      }),
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '2.0.0',
      round,
      author: fx.users.editor.id,
    } as never,
  })
  await dated('lesson_bundle_versions', id, at)
  return id
}

async function deckVersion(deckId: number, round: number, at: string) {
  const { id } = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deckId,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      round,
      author: fx.users.editor.id,
      spec: storeDeckSpec(pilotDeckSpec()),
    } as never,
  })
  await dated('deck_versions', id, at)
  return id
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  await setForumEnabled(fx.payload, true)
  for (const role of ROLES) tokens[role] = await login(fx.users[role].email, fx.password)
  mustChoose = await createUserVerified(fx.payload, {
    name: `${MARK}Must choose`,
    email: `${MARK.toLowerCase()}must-choose-note@example.com`,
    password: fx.password,
  })
  tokens.mustChoose = await login(mustChoose.email, fx.password)
  await drizzleOf(fx.payload).execute(
    sql`UPDATE users SET must_change_password = true WHERE id = ${mustChoose.id}`,
  )

  // In March the lesson was the second of the plan.
  const [first, second, ...rest] = raw.LESSONS
  plan.march = await planVersion([second!, first!, ...rest], 1, MARCH)
  plan.june = await planVersion(raw.LESSONS, 2, JUNE)
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: {
      aresUnitId: raw.META.unitId,
      aresLessons: raw.LESSONS.map((lesson) => ({ lessonId: lesson.lessonId })),
      officialVersion: plan.june,
    },
  })
  const { id: deckId } = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK}Lesson 1 deck`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: raw.META.substrand_id,
      lessonNumber: 1,
      importFingerprint: `${MARK}classroom-notes`,
    },
  })
  deck.march = await deckVersion(deckId, 1, MARCH)
  deck.june = await deckVersion(deckId, 2, JUNE)
  await fx.payload.update({
    collection: 'decks',
    id: deckId,
    data: { officialVersion: deck.june },
  })
}, 120_000)

afterEach(async () => {
  await setForumEnabled(fx.payload, true)
  const owners = sqlIdList([...Object.values(fx.users), mustChoose].map(({ id }) => id))
  await drizzleOf(fx.payload).execute(sql`DELETE FROM feedback_notes WHERE owner_id IN (${owners})`)
})

afterAll(async () => {
  if (!fx) return
  await clearPostingCaps(fx.payload, Object.values(fx.users))
  if (mustChoose) {
    await clearLoginTargetBudget(fx.payload, mustChoose.email)
    await deleteUserFixture(fx.payload, mustChoose.id)
  }
  await fx.teardown()
})

describe('who can send', () => {
  it.each(ROLES)('saves for the %s who is signed in, for nobody else', async (role) => {
    const note = await saved(slideNote({ owner: fx.users.siteAdmin.id }), role)
    expect(note).toMatchObject({
      owner: fx.users[role].id,
      source: 'classroom-manager',
      refDeckVersion: deck.june,
    })
  })

  it('answers not_signed_in without a sign-in, and to an account that must choose a password', async () => {
    const note = slideNote()
    expect(await send(note, { as: null })).toEqual(refused(401, 'not_signed_in'))
    expect(await send(note, { as: 'mustChoose' })).toEqual(refused(401, 'not_signed_in'))
    expect(await countOf(mustChoose)).toBe(0)
  })

  it('refuses a browser on another port or site, and takes one from this address', async () => {
    const { protocol, hostname, origin } = new URL(HTTP_BASE)
    const elsewhere: Record<string, string>[] = [
      { Origin: `${protocol}//${hostname}:9999` },
      { Origin: 'https://evil.example' },
      { Origin: 'null' },
      { Origin: `${protocol}//${hostname}:9999`, 'Sec-Fetch-Site': 'same-site' },
    ]
    for (const headers of elsewhere) {
      const { status } = await send(slideNote(), { headers })
      // 401 when the sign-in cookie is already refused, 403 from the endpoint's own check.
      expect([401, 403], JSON.stringify(headers)).toContain(status)
    }
    expect(await countOf()).toBe(0)
    expect((await send(slideNote(), { headers: { Origin: origin } })).status).toBe(201)
  })

  it('answers notes_off while the forum is off, and saves the same note once it is on', async () => {
    const note = slideNote()
    await setForumEnabled(fx.payload, false)
    expect(await send(note)).toEqual(refused(403, 'notes_off'))
    await setForumEnabled(fx.payload, true)
    expect((await send(note)).status).toBe(201)
  })
})

describe('a repeat', () => {
  /** The same `noteId`, now with everything else wrong and for a lesson that does not exist. */
  const late = (noteId: string) => send({ noteId }, { lesson: 'gone' })

  it('answers 200 with the same answer, also after the note was posted', async () => {
    const body = slideNote()
    const note = await saved(body)
    const answer = { status: 200, body: { noteId: body.noteId, savedAt: note.createdAt } }
    expect(await send({ ...body, text: 'Something else' })).toEqual(answer)
    expect(await late(body.noteId)).toEqual(answer)
    expect((await post(note)).status).toBe(201)
    expect(await late(body.noteId)).toEqual(answer)
    expect(await stored(body.noteId)).toMatchObject([{ id: note.id, text: note.text }])
  })

  it('answers 200 after the note was deleted, and does not bring it back', async () => {
    const body = slideNote()
    const note = await saved(body)
    const deleted = await fetch(url(`/api/feedback-notes/${note.id}`), {
      method: 'DELETE',
      headers: { Authorization: `JWT ${tokens.teacher}` },
    })
    expect(deleted.status).toBe(200)
    expect(await send(body)).toEqual({
      status: 200,
      body: { noteId: body.noteId, savedAt: note.createdAt },
    })
    expect(await stored(body.noteId)).toMatchObject([{ id: note.id, text: null, refSlide: null }])
    expect(await page('/discuss')).not.toContain('id="notes-for-later"')
  })

  it('sent five times at once is saved once; a colleague may use the same noteId', async () => {
    const body = slideNote()
    const all = await Promise.all(Array.from({ length: 5 }, () => send(body)))
    expect(all.map(({ status }) => status).sort()).toEqual([200, 200, 200, 200, 201])
    expect(new Set(all.map((each) => each.body.savedAt)).size).toBe(1)
    expect(await countOf()).toBe(1)
    expect((await send(body, { as: 'editor' })).status).toBe(201)
  })
})

describe('what is wrong with a note', () => {
  it.each<[string, () => unknown]>([
    ['noteId', () => slideNote({ noteId: undefined })],
    ['noteId', () => slideNote({ noteId: 'short' })],
    ['about', () => slideNote({ about: 'deck' })],
    ['presentationVersion', () => slideNote({ presentationVersion: undefined })],
    ['slide', () => slideNote({ slide: undefined })],
    ['slide', () => slideNote({ slide: '5' })],
    ['slide', () => slideNote({ slide: 0 })],
    ['slide', () => slideNote({ slide: SUMMARY + 1 })],
    ['lessonPlanVersion', () => lessonNote({ lessonPlanVersion: 'latest' })],
    ['originalSlide', () => lessonNote({ originalSlide: 'five' })],
    ['originalPresentationVersion', () => lessonNote({ originalPresentationVersion: 4 })],
    ['tags', () => slideNote({ tags: ['spam'] })],
    ['tags', () => slideNote({ tags: 'mistake' })],
    ['tags', () => slideNote({ tags: ['mistake', 'unclear', 'too-long', 'idea'] })],
    ['text', () => slideNote({ text: 'x'.repeat(501) })],
    ['text', () => slideNote({ text: 'x'.repeat(20_000) })],
    ['text', () => slideNote({ text: ' ', tags: [] })],
    ['writtenAt', () => slideNote({ writtenAt: undefined })],
    ['writtenAt', () => slideNote({ writtenAt: 'yesterday' })],
  ])('answers 400 naming %s, and saves nothing', async (field, body) => {
    expect(await send(body())).toEqual(invalid(field))
    expect(await countOf()).toBe(0)
  })

  it('takes a note of 500 characters, or with only a tag', async () => {
    expect((await saved(slideNote({ text: 'x'.repeat(500), tags: [] }))).text).toHaveLength(500)
    expect((await saved(slideNote({ text: undefined }))).tags).toEqual(['unclear'])
  })

  it('answers not_found for no such lesson, and for a slide of a lesson with no presentation', async () => {
    expect(await send(slideNote(), { lesson: 'gone' })).toEqual(refused(404, 'not_found'))
    expect(await send(lessonNote(), { lesson: 'gone' })).toEqual(refused(404, 'not_found'))
    expect(await send(slideNote(), { lesson: withoutDeck })).toEqual(refused(404, 'not_found'))
    expect((await send(lessonNote(), { lesson: withoutDeck })).status).toBe(201)
  })

  it('answers too_many_notes at 200 waiting notes', async () => {
    await drizzleOf(fx.payload).execute(sql`
      INSERT INTO feedback_notes (owner_id, client_note_id, text, written_at, source)
      SELECT ${fx.users.teacher.id}, 'cap-test-padding-' || n, 'x', now(), 'maandalio'
        FROM generate_series(1, 200) n`)
    expect(await send(slideNote())).toEqual(refused(409, 'too_many_notes'))
    expect(await countOf()).toBe(200)
  })
})

describe('the version the teacher saw', () => {
  it('is the newest with that number at writtenAt, or now for a time in the future', async () => {
    const future = new Date(Date.now() + 86_400_000 * 400).toISOString()
    for (const [writtenAt, when] of [
      [APRIL, 'march'],
      [MARCH, 'march'],
      [JUNE, 'june'],
      [JULY, 'june'],
      [future, 'june'],
    ] as const) {
      const slide = await saved(slideNote({ writtenAt }), 'editor')
      expect(slide.refDeckVersion, writtenAt).toBe(deck[when])
      const lesson = await saved(lessonNote({ writtenAt, lessonPlanVersion: '2.0.0' }), 'editor')
      // The same lesson, at its own place in each version.
      expect([lesson.refVersion, lesson.refLesson], writtenAt).toEqual([
        plan[when],
        when === 'march' ? 2 : 1,
      ])
      if (writtenAt === future) {
        expect(Date.parse(slide.writtenAt)).toBeLessThanOrEqual(Date.now())
      } else expect(slide.writtenAt).toBe(writtenAt)
    }
  })

  it('is gone when there was none yet, or never one with that number', async () => {
    const gone = refused(409, 'version_gone')
    for (const extra of [{ writtenAt: BEFORE }, { presentationVersion: '9.9.9' }]) {
      expect(await send(slideNote(extra), { as: 'editor' })).toEqual(gone)
    }
    for (const extra of [
      { writtenAt: BEFORE, lessonPlanVersion: '2.0.0' },
      { lessonPlanVersion: '9.9.9' },
    ]) {
      expect(await send(lessonNote(extra), { as: 'editor' })).toEqual(gone)
    }
    expect(await countOf(fx.users.editor)).toBe(0)
    // Without a version it is today's Official, whenever it was written.
    expect((await saved(lessonNote({ writtenAt: BEFORE }))).refVersion).toBe(plan.june)
  })

  it('is gone for a teacher who may not open it: never saved on the newer one instead', async () => {
    const gone = refused(409, 'version_gone')
    expect(await send(slideNote({ writtenAt: APRIL }))).toEqual(gone)
    const lesson = lessonNote({ writtenAt: APRIL, lessonPlanVersion: '2.0.0' })
    expect(await send(lesson)).toEqual(gone)
    expect(await countOf()).toBe(0)
  })

  it('is gone once a new release replaced it, for a Site Administrator too', async () => {
    const mark = (at: string | null) =>
      drizzleOf(fx.payload).execute(
        sql`UPDATE deck_versions SET replaced_at = ${at}::timestamptz WHERE id = ${deck.march}`,
      )
    await mark(JUNE)
    try {
      for (const as of ['editor', 'siteAdmin'] as const) {
        const res = await send(slideNote({ writtenAt: APRIL }), { as })
        expect(res, as).toEqual(refused(409, 'version_gone'))
      }
    } finally {
      await mark(null)
    }
  })
})

describe('in Notes for later', () => {
  it('a slide note shows its lesson, version and slide to its owner only, and can be posted', async () => {
    const body = slideNote()
    const note = await saved(body)
    // PowerPoint slide 8 is slide 2 of the presentation, as the editor and the forum count.
    expect(note).toMatchObject({
      refDeckVersion: deck.june,
      refLesson: 1,
      refLessonKey: `ares:${lessonId}`,
      refSlide: 2,
      originalSlide: null,
      originalVersionLabel: null,
      tags: ['unclear'],
      writtenAt: JULY,
    })
    expect(note.refLabel).toContain('Lesson 1 presentation (1.0.0)')
    const list = await page('/discuss')
    for (const words of [body.text, 'Slide 2 · Unclear']) expect(list).toContain(words)
    expect(await page('/discuss', 'siteAdmin')).not.toContain(body.text)

    expect(await page(`/discuss/new?note=${note.id}`)).toContain(body.text)
    const topic = await post(note)
    expect(topic.status, await topic.clone().text()).toBe(201)
    expect((await topic.json()).doc).toMatchObject({ refDeckVersion: deck.june, refSlide: 2 })
    expect((await stored(body.noteId))[0]!.postedAt).toBeTruthy()
  })

  it('a whole-lesson note shows its lesson and the slide it was first written about', async () => {
    const body = lessonNote({ originalPresentationVersion: '1.0.4', originalSlide: 5 })
    const note = await saved(body)
    expect(note).toMatchObject({
      refVersion: plan.june,
      refDeckVersion: null,
      refLesson: 1,
      refLessonKey: `ares:${lessonId}`,
      refSlide: null,
      originalVersionLabel: '1.0.4',
      originalSlide: 5,
    })
    const list = await page('/discuss')
    for (const words of [body.text, 'Lesson 1 · Unclear', 'Written for slide 5 of version 1.0.4']) {
      expect(list).toContain(words)
    }
    expect(await page('/discuss', 'siteAdmin')).not.toContain(body.text)

    const topic = await post(note)
    expect(topic.status, await topic.clone().text()).toBe(201)
    expect((await topic.json()).doc).toMatchObject({ refVersion: plan.june, refLesson: 1 })
  })

  it('a note on a slide the builder adds is about the presentation, and says which slide', async () => {
    for (const slide of [1, FIRST - 1, SUMMARY]) {
      expect(await saved(slideNote({ slide }))).toMatchObject({
        refDeckVersion: deck.june,
        refSlide: null,
        originalVersionLabel: '1.0.0',
        originalSlide: slide,
      })
      expect(await page('/discuss')).toContain(`Written for slide ${slide} of version 1.0.0`)
    }
    expect((await saved(slideNote({ slide: FIRST }))).refSlide).toBe(1)
    expect((await saved(slideNote({ slide: SUMMARY - 1 }))).refSlide).toBe(own)
  })
})
