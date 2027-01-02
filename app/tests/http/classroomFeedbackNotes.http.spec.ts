/**
 * Notes for later from Classroom Navigator, over the wire (issue 1294; contract
 * docs/CLASSROOM-MANAGER-API.md §6a): every answer of the contract's table, and the note in its owner's
 * list. Sent as Classroom Navigator's server sends it, with only the sign-in cookie.
 *
 * The school key, which needs the server-only port, is in `classroomKey.http.spec.ts`. This app runs
 * with `SERVER_URL` empty; the same call to an app with an HTTPS `SERVER_URL` is in
 * `firstUserBootstrap.http.spec.ts`, which must be the first to use that app.
 *
 * ⚑ ONE NUMBER, TWO VERSIONS. The lesson plan has two versions 2.0.0 and its presentation two 1.0.0, one of
 * each made 20 days ago and one 10 days ago, as after a new ARES release (issue 770). Each was the
 * Official one; the newer ones are now.
 */
import { sql } from '@payloadcms/db-postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { rawToBundle } from '../../src/ingest/toBundle'
import { discardHoldOf } from '../../src/lib/deletedItems'
import { ADVISORY_LOCKS, sqlIdList } from '../../src/lib/txDb'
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
import { stillPendingAfterWindow, whileLockHeld } from '../helpers/rowLocks'

// Within the 30 days a deleted version is kept: older notes have a stricter rule, tested by itself.
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
const BEFORE = daysAgo(25)
const OLDER = daysAgo(20)
const BETWEEN = daysAgo(15)
const NEWER = daysAgo(10)
const AFTER = daysAgo(5)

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
const plan = { older: 0, newer: 0 }
const deck = { older: 0, newer: 0 }
let deckId: number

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
  writtenAt: AFTER,
  ...extra,
})
const lessonNote = (extra: Record<string, unknown> = {}) =>
  slideNote({ about: 'lesson', presentationVersion: undefined, slide: undefined, ...extra })

const exactSlide = (extra: Record<string, unknown> = {}) =>
  slideNote({ presentationVersionId: deck.newer, lessonPlanVersionId: plan.newer, ...extra })

type CatalogueVersion = { version: string; versionId: number; tag: string }

async function currentVersions() {
  const res = await fetch(url('/api/v1/classroom/current'), { headers: cookie('teacher') })
  expect(res.status, await res.clone().text()).toBe(200)
  const { units } = (await res.json()) as {
    units: {
      unitId: string
      lessonPlan: CatalogueVersion
      lessons: { lessonId: string; presentation: CatalogueVersion | null }[]
    }[]
  }
  const unit = units.find(({ unitId }) => unitId === raw.META.unitId)!
  const presentation = unit.lessons.find((row) => row.lessonId === lessonId)!.presentation!
  return { presentation, lessonPlan: unit.lessonPlan }
}

function cachedSlide({ presentation, lessonPlan }: Awaited<ReturnType<typeof currentVersions>>) {
  return slideNote({
    presentationVersion: presentation.version,
    presentationVersionId: presentation.versionId,
    lessonPlanVersionId: lessonPlan.versionId,
    writtenAt: new Date().toISOString(),
  })
}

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

async function planVersion(
  lessons: typeof raw.LESSONS,
  round: number,
  at: string,
  semver = '2.0.0',
  parentId = fx.plan.id,
) {
  const { id } = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...rawToBundle({
        ...raw,
        META: { ...raw.META, titleDoc: `${MARK}Classroom plan` },
        LESSONS: lessons,
      }),
      lessonPlan: parentId,
      subjectGrade: fx.subjectGrade.id,
      semver,
      round,
      author: fx.users.editor.id,
    } as never,
  })
  await dated('lesson_bundle_versions', id, at)
  return id
}

async function deckVersion(round: number, at: string) {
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

const makeOfficial = (collection: 'lesson-plans' | 'decks', id: number, officialVersion: number) =>
  fx.payload.update({ collection, id, data: { officialVersion } })

/** Delete a version as a person does: it is then held in Recently deleted. */
const deleteVersion = (collection: 'lesson-bundle-versions' | 'deck-versions', id: number) =>
  fx.payload.delete({ collection, id })

/**
 * Forget that a purged plan version was ever Official (its two `official_history` keys), so that the
 * later tests of this file are not refused for it: a purged Official version refuses slide notes for its
 * plan from then on (issue 1299, R1).
 */
const forgetOfficial = (id: number) =>
  drizzleOf(fx.payload).execute(
    sql`DELETE FROM official_history WHERE version IN (${sql.join(
      [
        `lesson-bundle-versions:${id}`,
        `lesson-plans:${fx.plan.id}:lesson-bundle-versions:${id}`,
      ].map((key) => sql`${key}`),
      sql`, `,
    )})`,
  )

/**
 * Send while another change holds the `table` row, as a promotion does; `change` runs in that change's
 * transaction and is committed before the note gets its turn.
 */
async function sendDuring(
  table: 'lesson_plans' | 'decks',
  id: number,
  body: unknown,
  change: ReturnType<typeof sql>,
) {
  let waiting!: ReturnType<typeof send>
  await whileLockHeld(
    fx.payload,
    sql`SELECT id FROM ${sql.identifier(table)} WHERE id = ${id} FOR UPDATE`,
    async (tx) => {
      waiting = send(body)
      expect(await stillPendingAfterWindow(waiting)).toBe(true)
      await tx.execute(change)
    },
  )
  return waiting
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

  // In the older version the lesson was the second of the plan.
  const [first, second, ...rest] = raw.LESSONS
  plan.older = await planVersion([second!, first!, ...rest], 1, OLDER)
  plan.newer = await planVersion(raw.LESSONS, 2, NEWER)
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: {
      aresUnitId: raw.META.unitId,
      aresLessons: raw.LESSONS.map((lesson) => ({ lessonId: lesson.lessonId })),
      officialVersion: plan.older,
    },
  })
  await makeOfficial('lesson-plans', fx.plan.id, plan.newer)
  ;({ id: deckId } = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK}Lesson 1 deck`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: raw.META.substrand_id,
      lessonNumber: 1,
      importFingerprint: `${MARK}classroom-notes`,
    },
  }))
  deck.older = await deckVersion(1, OLDER)
  deck.newer = await deckVersion(2, NEWER)
  await makeOfficial('decks', deckId, deck.older)
  await makeOfficial('decks', deckId, deck.newer)
  // Only an upload that replaces them starts a new round, in SQL (lib/replaceSeries.ts).
  const db = drizzleOf(fx.payload)
  await db.execute(sql`UPDATE lesson_plans SET round = 2 WHERE id = ${fx.plan.id}`)
  await db.execute(sql`UPDATE decks SET round = 2 WHERE id = ${deckId}`)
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
      refDeckVersion: deck.newer,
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
    ['text', () => slideNote({ text: `${'x'.repeat(500)} ` })],
    ['text', () => lessonNote({ text: `\n${'x'.repeat(500)}` })],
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

describe('notes with exact version IDs', () => {
  const gone = refused(409, 'version_gone')

  it('keeps the IDs of the cached file when a new release replaces its 1.0.0', async () => {
    const cached = await currentVersions()
    expect(cached.presentation).toMatchObject({ version: '1.0.0', versionId: deck.newer })
    const replacement = await deckVersion(3, new Date().toISOString())
    const db = drizzleOf(fx.payload)
    const stamp = (at: string | null) =>
      db.execute(
        sql`UPDATE deck_versions SET replaced_at = ${at}::timestamptz WHERE id = ${deck.newer}`,
      )
    try {
      // Same series and label, with a new Official and a stamped previous release, as on Replace.
      await makeOfficial('decks', deckId, replacement)
      await stamp(new Date().toISOString())
      const fresh = await currentVersions()
      expect(fresh.presentation).toMatchObject({ version: '1.0.0', versionId: replacement })
      expect(fresh.presentation.tag).not.toBe(cached.presentation.tag)
      expect(fresh.lessonPlan).toEqual(cached.lessonPlan)

      // The teacher wrote the note while the old file was still open, after the replacement.
      const queued = cachedSlide(cached)
      for (const as of ['teacher', 'siteAdmin'] as const) {
        expect(await send(queued, { as })).toEqual(gone)
        expect(await countOf(fx.users[as])).toBe(0)
      }
      expect(await saved(cachedSlide(fresh))).toMatchObject({
        refDeckVersion: replacement,
        refSlide: 2,
      })
    } finally {
      await stamp(null)
      await makeOfficial('decks', deckId, deck.newer)
      await deleteVersion('deck-versions', replacement)
      await discardHoldOf(fx.payload, 'deck-versions', replacement)
    }
  })

  it.each(['adds', 'removes'])(
    'uses the cached layout when the Official plan %s resources',
    async (change) => {
      const lessons = structuredClone(raw.LESSONS)
      for (const phase of Object.values(lessons[0]!.resourceLinks)) {
        Object.assign(phase, { video: null, reading: null })
      }
      const bare = await planVersion(lessons, 2, daysAgo(7), '2.0.5')
      const [first, second] = change === 'adds' ? [bare, plan.newer] : [plan.newer, bare]
      try {
        await makeOfficial('lesson-plans', fx.plan.id, first)
        const cached = await currentVersions()
        const queued = cachedSlide(cached)
        expect(cached.lessonPlan.versionId).toBe(first)
        expect(cached.presentation.versionId).toBe(deck.newer)
        await makeOfficial('lesson-plans', fx.plan.id, second)
        const fresh = await currentVersions()
        expect(fresh.lessonPlan.versionId).toBe(second)
        expect(fresh.presentation.versionId).toBe(deck.newer)
        expect(fresh.presentation.tag).not.toBe(cached.presentation.tag)

        expect(await saved(queued, 'editor')).toMatchObject({
          refDeckVersion: deck.newer,
          refSlide: change === 'adds' ? 3 : 2,
        })
        expect(await send(queued)).toEqual(gone)
        expect(await countOf()).toBe(0)
        expect(
          await saved(
            lessonNote({
              originalPresentationVersion: queued.presentationVersion,
              originalSlide: queued.slide,
              writtenAt: queued.writtenAt,
            }),
          ),
        ).toMatchObject({
          refVersion: second,
          refDeckVersion: null,
          refSlide: null,
          originalVersionLabel: queued.presentationVersion,
          originalSlide: queued.slide,
        })
      } finally {
        await makeOfficial('lesson-plans', fx.plan.id, plan.newer)
        await deleteVersion('lesson-bundle-versions', bare)
        await discardHoldOf(fx.payload, 'lesson-bundle-versions', bare)
        await forgetOfficial(bare)
      }
    },
  )

  it('refuses missing versions and versions the signed-in teacher cannot read', async () => {
    const missing = 2_147_483_647
    for (const note of [
      exactSlide({ presentationVersionId: missing }),
      exactSlide({ lessonPlanVersionId: missing }),
      exactSlide({ presentationVersionId: deck.older }),
      exactSlide({ lessonPlanVersionId: plan.older }),
      lessonNote({ lessonPlanVersionId: missing }),
      lessonNote({ lessonPlanVersionId: plan.older }),
    ]) {
      expect(await send(note)).toEqual(gone)
    }
    expect(await countOf()).toBe(0)
  })

  it('requires the pair for a slide and checks the ID types and version labels', async () => {
    for (const [field, extra] of [
      ['presentationVersionId', { presentationVersionId: undefined }],
      ['presentationVersionId', { presentationVersionId: String(deck.newer) }],
      ['lessonPlanVersionId', { lessonPlanVersionId: undefined }],
      ['lessonPlanVersionId', { lessonPlanVersionId: null }],
      ['lessonPlanVersionId', { lessonPlanVersionId: 2_147_483_648 }],
      ['lessonPlanVersionId', { lessonPlanVersionId: 1.5 }],
      ['presentationVersion', { presentationVersion: '9.9.9' }],
    ] as const) {
      expect(await send(exactSlide(extra))).toEqual(invalid(field))
    }
    expect(
      await send(lessonNote({ lessonPlanVersionId: plan.newer, lessonPlanVersion: '9.9.9' })),
    ).toEqual(invalid('lessonPlanVersion'))
    expect(await countOf()).toBe(0)
  })

  it('scopes exact lookups to the requested lesson and preserves sign-in refusals', async () => {
    const note = exactSlide()
    expect(await send(note, { lesson: withoutDeck })).toEqual(gone)
    expect(await send(note, { lesson: 'gone' })).toEqual(refused(404, 'not_found'))
    expect(await send(note, { as: null })).toEqual(refused(401, 'not_signed_in'))
    expect(await send(note, { as: 'mustChoose' })).toEqual(refused(401, 'not_signed_in'))
    await setForumEnabled(fx.payload, false)
    expect(await send(note)).toEqual(refused(403, 'notes_off'))
    expect(await countOf()).toBe(0)
  })

  it('refuses a plan ID from another unit even if the version contains the requested lesson ID', async () => {
    const other = await fx.payload.create({
      collection: 'lesson-plans',
      data: { title: `${MARK}Another plan`, subjectGrade: fx.subjectGrade.id },
    })
    const foreign = await planVersion(raw.LESSONS, 1, NEWER, '2.0.0', other.id)
    const as = 'siteAdmin'
    expect(await send(exactSlide({ lessonPlanVersionId: foreign }), { as })).toEqual(gone)
    expect(await send(lessonNote({ lessonPlanVersionId: foreign }), { as })).toEqual(gone)
    expect(await send(exactSlide({ lessonPlanVersionId: fx.version.id }), { as })).toEqual(gone)
    expect(await countOf(fx.users.siteAdmin)).toBe(0)
  })

  it('uses the supplied plan ID and the lesson number in that version for a whole-lesson note', async () => {
    expect(await saved(lessonNote({ lessonPlanVersionId: plan.older }), 'editor')).toMatchObject({
      refVersion: plan.older,
      refLesson: 2,
      refDeckVersion: null,
      refSlide: null,
    })
    expect(await saved(lessonNote())).toMatchObject({ refVersion: plan.newer, refLesson: 1 })
  })

  it('refuses exact versions created after the note was written', async () => {
    const writtenAt = daysAgo(2)
    const createdAt = new Date().toISOString()
    try {
      // Keep the current Official versions readable and move their timestamps past this note.
      await dated('deck_versions', deck.newer, createdAt)
      await dated('lesson_bundle_versions', plan.newer, createdAt)
      expect(
        await send(
          exactSlide({
            presentationVersionId: deck.newer,
            lessonPlanVersionId: plan.newer,
            writtenAt,
          }),
        ),
      ).toEqual(gone)
      expect(await send(lessonNote({ lessonPlanVersionId: plan.newer, writtenAt }))).toEqual(gone)
      // Each exact lookup rejects independently, even when the other version is old enough.
      await dated('lesson_bundle_versions', plan.newer, NEWER)
      expect(
        await send(
          exactSlide({
            presentationVersionId: deck.newer,
            lessonPlanVersionId: plan.newer,
            writtenAt,
          }),
        ),
      ).toEqual(gone)
      await dated('deck_versions', deck.newer, NEWER)
      expect(await saved(exactSlide({ writtenAt: AFTER }))).toMatchObject({
        refDeckVersion: deck.newer,
        refSlide: 2,
      })
      expect(
        await saved(lessonNote({ lessonPlanVersionId: plan.newer, writtenAt: AFTER })),
      ).toMatchObject({
        refVersion: plan.newer,
        refLesson: 1,
      })
    } finally {
      await dated('deck_versions', deck.newer, NEWER)
      await dated('lesson_bundle_versions', plan.newer, NEWER)
    }
  })
})

describe('the version the teacher saw', () => {
  it('is the newest with that number at writtenAt, or now for a time in the future', async () => {
    const future = new Date(Date.now() + 86_400_000 * 400).toISOString()
    for (const [writtenAt, when] of [
      [BETWEEN, 'older'],
      [OLDER, 'older'],
      [NEWER, 'newer'],
      [AFTER, 'newer'],
      [future, 'newer'],
    ] as const) {
      const slide = await saved(slideNote({ writtenAt }), 'editor')
      expect(slide.refDeckVersion, writtenAt).toBe(deck[when])
      const lesson = await saved(lessonNote({ writtenAt, lessonPlanVersion: '2.0.0' }), 'editor')
      // The same lesson, at its own place in each version.
      expect([lesson.refVersion, lesson.refLesson], writtenAt).toEqual([
        plan[when],
        when === 'older' ? 2 : 1,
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
    expect((await saved(lessonNote({ writtenAt: BEFORE }))).refVersion).toBe(plan.newer)
  })

  it('is gone for a teacher who may not open it: never saved on the newer one instead', async () => {
    const gone = refused(409, 'version_gone')
    expect(await send(slideNote({ writtenAt: BETWEEN }))).toEqual(gone)
    const lesson = lessonNote({ writtenAt: BETWEEN, lessonPlanVersion: '2.0.0' })
    expect(await send(lesson)).toEqual(gone)
    expect(await countOf()).toBe(0)
  })

  it('is gone once a new release replaced it, for a Site Administrator too', async () => {
    const mark = (at: string | null) =>
      drizzleOf(fx.payload).execute(
        sql`UPDATE deck_versions SET replaced_at = ${at}::timestamptz WHERE id = ${deck.older}`,
      )
    await mark(NEWER)
    try {
      for (const as of ['editor', 'siteAdmin'] as const) {
        const res = await send(slideNote({ writtenAt: BETWEEN }), { as })
        expect(res, as).toEqual(refused(409, 'version_gone'))
      }
    } finally {
      await mark(null)
    }
  })
})

describe('a version that has been deleted', () => {
  const gone = refused(409, 'version_gone')

  it.each(['deck-versions', 'lesson-bundle-versions'] as const)(
    'is never swapped for an older one with its number (%s)',
    async (collection) => {
      const id =
        collection === 'deck-versions'
          ? await deckVersion(3, daysAgo(8))
          : await planVersion(raw.LESSONS, 3, daysAgo(8))
      const note = (writtenAt: string) =>
        collection === 'deck-versions'
          ? slideNote({ writtenAt })
          : lessonNote({ writtenAt, lessonPlanVersion: '2.0.0' })
      try {
        await deleteVersion(collection, id)
        expect(await send(note(AFTER), { as: 'editor' })).toEqual(gone)
        // Written before the deleted one was made: it is about the one before it.
        expect((await send(note(daysAgo(9)), { as: 'editor' })).status).toBe(201)
      } finally {
        await discardHoldOf(fx.payload, collection, id)
      }
      expect((await send(note(AFTER), { as: 'editor' })).status).toBe(201)
    },
  )

  it('is forgotten after 30 days, so an older note is not trusted to an older round', async () => {
    const note = (days: number) =>
      lessonNote({ lessonPlanVersion: '2.0.0', writtenAt: daysAgo(days) })
    await dated('lesson_bundle_versions', plan.older, daysAgo(60))
    try {
      expect(await send(note(50), { as: 'editor' })).toEqual(gone)
      expect((await send(note(29), { as: 'editor' })).status).toBe(201)
    } finally {
      await dated('lesson_bundle_versions', plan.older, OLDER)
    }
  })
})

describe('the lesson plan the PowerPoint was built with', () => {
  it('must not leave the slide number uncertain: Official ones with and without resources', async () => {
    const gone = refused(409, 'version_gone')
    const lessons = structuredClone(raw.LESSONS)
    for (const phase of Object.values(lessons[0]!.resourceLinks)) {
      Object.assign(phase, { video: null, reading: null })
    }
    const bare = await planVersion(lessons, 2, daysAgo(7), '2.0.1')
    try {
      // Never Official, so never shown.
      expect((await send(slideNote())).status).toBe(201)
      await makeOfficial('lesson-plans', fx.plan.id, bare)
      expect(await send(slideNote())).toEqual(gone)
      // Written before it was made: every plan until then had the resources slide.
      expect((await saved(slideNote({ writtenAt: daysAgo(9) }))).refSlide).toBe(2)
      await makeOfficial('lesson-plans', fx.plan.id, plan.newer)
      expect(await send(slideNote())).toEqual(gone)
      await deleteVersion('lesson-bundle-versions', bare)
      expect(await send(slideNote())).toEqual(gone)
      // A presentation version made after the last change was only ever built with today's plan.
      await dated('deck_versions', deck.newer, new Date().toISOString())
      expect((await send(slideNote({ writtenAt: daysAgo(-1) }))).status).toBe(201)
    } finally {
      await dated('deck_versions', deck.newer, NEWER)
      await makeOfficial('lesson-plans', fx.plan.id, plan.newer)
      await discardHoldOf(fx.payload, 'lesson-bundle-versions', bare)
      await forgetOfficial(bare)
    }
  })

  it('is gone once the Official plan it may have been built with is purged (issue 1299, R1)', async () => {
    const lessons = structuredClone(raw.LESSONS)
    for (const phase of Object.values(lessons[0]!.resourceLinks)) {
      Object.assign(phase, { video: null, reading: null })
    }
    const bare = await planVersion(lessons, 2, daysAgo(7), '2.0.4')
    try {
      // Official without the resources slide, as when the PowerPoint was built.
      await makeOfficial('lesson-plans', fx.plan.id, bare)
      // Promoted to a plan with the slide; the previous plan is deleted and purged. The version is no
      // longer shown, and nothing else says what its slides were.
      await makeOfficial('lesson-plans', fx.plan.id, plan.newer)
      await deleteVersion('lesson-bundle-versions', bare)
      // Still held, it is counted from its hold, and its slides differ from the plan now Official: 409 too.
      expect((await send(slideNote())).status).toBe(409)
      await discardHoldOf(fx.payload, 'lesson-bundle-versions', bare)
      expect(await send(slideNote())).toEqual(refused(409, 'version_gone'))
      expect(await countOf()).toBe(0)
    } finally {
      await makeOfficial('lesson-plans', fx.plan.id, plan.newer)
      await discardHoldOf(fx.payload, 'lesson-bundle-versions', bare)
      await forgetOfficial(bare)
    }
  })

  it('is not refused by a purged version from before parent keys, which says no plan (issue 1299, R1)', async () => {
    // A plain key with no parent key and no version or deletion behind it: what a version that was Official
    // and purged before parent keys existed leaves. It cannot say which plan it was for, so it refuses none.
    const legacy = `lesson-bundle-versions:${2_000_000_001}`
    const db = drizzleOf(fx.payload)
    await db.execute(sql`INSERT INTO official_history (version) VALUES (${legacy})`)
    try {
      await saved(slideNote())
    } finally {
      await db.execute(sql`DELETE FROM official_history WHERE version = ${legacy}`)
    }
  })
})

describe('a note that waits for another change', () => {
  it.each([
    ['presentation', 'decks', () => slideNote()],
    ['lesson plan', 'lesson_plans', () => lessonNote({ lessonPlanVersion: '2.0.0' })],
  ] as const)(
    'is refused when a promotion of the %s takes its version away',
    async (_name, table, note) => {
      const [id, { older, newer }] = table === 'decks' ? [deckId, deck] : [fx.plan.id, plan]
      const point = (version: number) =>
        sql`UPDATE ${sql.identifier(table)} SET official_version_id = ${version} WHERE id = ${id}`
      try {
        expect(await sendDuring(table, id, note(), point(older))).toEqual(
          refused(409, 'version_gone'),
        )
        expect(await countOf()).toBe(0)
      } finally {
        await drizzleOf(fx.payload).execute(point(newer))
      }
    },
  )

  it('with a time in the future is not about a version made while it waited', async () => {
    const body = slideNote({ writtenAt: daysAgo(-1) })
    const owner = fx.users.editor
    let made = 0
    let waiting!: ReturnType<typeof send>
    try {
      await whileLockHeld(
        fx.payload,
        sql`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.feedbackNotes.classifier}, ${owner.id})`,
        async () => {
          waiting = send(body, { as: 'editor' })
          expect(await stillPendingAfterWindow(waiting)).toBe(true)
          made = await deckVersion(3, new Date().toISOString())
          await makeOfficial('decks', deckId, made)
        },
      )
      expect((await waiting).status).toBe(201)
      const [note] = await stored(body.noteId, owner)
      expect(note!.refDeckVersion).toBe(deck.newer)
    } finally {
      await makeOfficial('decks', deckId, deck.newer)
      if (made) {
        await deleteVersion('deck-versions', made)
        await discardHoldOf(fx.payload, 'deck-versions', made)
      }
    }
  })
})

describe('in Notes for later', () => {
  it('a slide note shows its lesson, version and slide to its owner only, and can be posted', async () => {
    const body = slideNote()
    const note = await saved(body)
    // PowerPoint slide 8 is slide 2 of the presentation, as the editor and the forum count.
    expect(note).toMatchObject({
      refDeckVersion: deck.newer,
      refLesson: 1,
      refLessonKey: `ares:${lessonId}`,
      refSlide: 2,
      originalSlide: null,
      originalVersionLabel: null,
      tags: ['unclear'],
      writtenAt: AFTER,
    })
    expect(note.refLabel).toContain('Lesson 1 presentation (1.0.0)')
    const list = await page('/discuss')
    for (const words of [body.text, 'Slide 2 · Unclear']) expect(list).toContain(words)
    expect(await page('/discuss', 'siteAdmin')).not.toContain(body.text)

    expect(await page(`/discuss/new?note=${note.id}`)).toContain(body.text)
    const topic = await post(note)
    expect(topic.status, await topic.clone().text()).toBe(201)
    expect((await topic.json()).doc).toMatchObject({ refDeckVersion: deck.newer, refSlide: 2 })
    expect((await stored(body.noteId))[0]!.postedAt).toBeTruthy()
  })

  it('a whole-lesson note shows its lesson and the slide it was first written about', async () => {
    const body = lessonNote({ originalPresentationVersion: '1.0.4', originalSlide: 5 })
    const note = await saved(body)
    expect(note).toMatchObject({
      refVersion: plan.newer,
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
    const { doc } = await topic.json()
    expect(doc).toMatchObject({
      refVersion: plan.newer,
      refLesson: 1,
      refSlide: null,
      originalVersionLabel: '1.0.4',
      originalSlide: 5,
    })
    expect(await page(`/discuss/${doc.id}`, 'siteAdmin')).toContain(
      'Lesson plan · Version 2.0.0 · Written for slide 5 of version 1.0.4',
    )
  })

  it('a note on a slide the builder adds is about the presentation, and says which slide', async () => {
    for (const slide of [1, FIRST - 1, SUMMARY]) {
      expect(await saved(slideNote({ slide }))).toMatchObject({
        refDeckVersion: deck.newer,
        refSlide: null,
        originalVersionLabel: '1.0.0',
        originalSlide: slide,
      })
      expect(await page('/discuss')).toContain(`Written for slide ${slide} of version 1.0.0`)
    }
    expect((await saved(slideNote({ slide: FIRST }))).refSlide).toBe(1)
    expect((await saved(slideNote({ slide: SUMMARY - 1 }))).refSlide).toBe(own)
  })

  describe('a note on an added slide, posted after its presentation’s lesson changed (issue 1478)', () => {
    const LINE = 'Written for slide 1 of version 1.0.0'
    /** Whether the form offers the slide, and what the server keeps when the note is posted unchanged. */
    const openAndPost = async (note: FeedbackNote) => {
      const offered = (await page(`/discuss/new?note=${note.id}`)).includes(LINE)
      const topic = await post(note)
      expect(topic.status, await topic.clone().text()).toBe(201)
      const { doc } = await topic.json()
      const shown = (await page(`/discuss/${doc.id}`)).includes(LINE)
      return { offered, shown, slide: doc.originalSlide ?? null, lesson: doc.refLesson }
    }

    it('keeps the slide while it is the same lesson, also under another number', async () => {
      const db = drizzleOf(fx.payload)
      const official = (id: number) =>
        db.execute(
          sql`UPDATE lesson_plans SET official_version_id = ${id} WHERE id = ${fx.plan.id}`,
        )
      const kept = { offered: true, shown: true, slide: 1 }
      expect(await openAndPost(await saved(slideNote({ slide: 1 })))).toEqual({
        ...kept,
        lesson: 1,
      })
      const note = await saved(slideNote({ slide: 1 }))
      // In the older plan version this lesson is the second.
      await official(plan.older)
      try {
        expect(await openAndPost(note)).toEqual({ ...kept, lesson: 2 })
      } finally {
        await official(plan.newer)
      }
    })

    it('leaves the slide out when the presentation is attached to another lesson', async () => {
      const db = drizzleOf(fx.payload)
      // In SQL, as Manage writes it (lib/derivedDocumentSave.ts): a presentation refuses other updates.
      const attach = (number: number, lesson: string) =>
        db.execute(
          sql`UPDATE decks SET lesson_number = ${number}, lesson_key = ${`ares:${lesson}`} WHERE id = ${deckId}`,
        )
      const note = await saved(slideNote({ slide: 1 }))
      await attach(2, withoutDeck)
      try {
        expect(await openAndPost(note)).toEqual({
          offered: false,
          shown: false,
          slide: null,
          lesson: 2,
        })
      } finally {
        await attach(1, lessonId)
      }
    })
  })
})
