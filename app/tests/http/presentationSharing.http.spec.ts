/**
 * Issue 654 over the wire: a presentation is emailed, messaged and discussed like a lesson plan.
 *
 *   POST /api/decks/:id/email?planVersion=&deckVersion=&as=pdf|pptx      one presentation
 *   POST /api/lesson-plan-presentations/:id/email?as=pdf                 all presentations as PDF
 *   POST /api/messages            { deckVersion }                        a message about one
 *   POST /api/discussion-topics   { refDeckVersion }                     a discussion about one
 *   POST /api/discussion-replies  { refDeckVersion }                     a reply about one
 *
 * Each gets its 401, its 404 (or the 400 a reference refusal is), and its happy path.
 * The forum's posting gate also has a 403 case.
 *
 * Like the lesson-plan email tests (`endpoints.http.spec.ts`), the 202 runs only where SMTP is set up
 * and the 503 only where it is not. CI's running app has no SMTP, so the 202 of both routes is also
 * asserted in `tests/int/presentationReferences.int.spec.ts`, through Payload's REST router (the one
 * `/api/[...slug]` uses) with a real sign-in token and SMTP set for that process. Every recipient is
 * unique to this file, so the shared per-address
 * budget of the other email tests is untouched. Each user may send 10 emails a day (refusals count),
 * so the two endpoints are called by different users.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { presentationVersionsPath } from '../../src/components/Discussions/referencePickerQueries'
import { storeDeckSpec } from '../../src/decks/storage'
import { relId } from '../../src/lib/relId'
import type { DeckVersion } from '../../src/payload-types'
import { clearPostingCaps, createTopicAs } from '../helpers/discussions'
import {
  MARK,
  minimalBundleContent,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'
import { aresUploadRequest, importDeckFixture } from '../helpers/aresUpload'
import { deckUploadZip, pilotDeckSpec } from '../helpers/pilotDeckSpec'

const smtpConfigured = !!process.env.SMTP_HOST?.trim()
const missing = 2_147_483_647
/** Reference values that are not ids: past Postgres's `integer` range, or not a positive integer. */
const notIds = [missing + 1, 99_999_999_999, '1e1', 1.5]
let fx: RoleFixture
const tokens: Partial<Record<RoleKey, string>> = {}
/** A plan version with a numbered lesson 1, which the presentation is shown with. */
let planVersionId: number
/**
 * A version of the same plan under another sub-strand ID, so none of its lessons is the presentation's:
 * the lesson page shows it no presentations. (Its lessons cannot simply skip 1: a version's lessons are
 * numbered by position on save, `numberBundleVersionRows`.)
 */
let otherSubstrandVersionId: number
let deckId: number
let deckVersionId: number
let deckAuthorId: number
let deckSemver: string
let label: string
let renderPlanVersionId: number

const to = (name: string) => `${MARK.toLowerCase()}${name}@example.com`

function post(path: string, role: RoleKey | undefined, body: unknown) {
  return fetch(url(path), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(role ? { Authorization: `JWT ${tokens[role]}` } : {}),
    },
    body: JSON.stringify(body),
  })
}

async function created<T>(response: Response): Promise<T> {
  const body = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(201)
  return body.doc as T
}

/** The queued email job for `recipient`, if any (completed rows are retained). */
async function emailJob(recipient: string) {
  const { docs } = await fx.payload.find({
    collection: 'payload-jobs',
    where: { taskSlug: { equals: 'emailVersionArtifact' } },
    limit: 100,
    sort: '-createdAt',
    depth: 0,
    overrideAccess: true,
  })
  return docs.find((job) => (job.input as { to?: string } | undefined)?.to === recipient)
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  await setForumEnabled(fx.payload, true)
  for (const role of ['teacher', 'editor', 'subjectAdmin'] as const) {
    tokens[role] = await login(fx.users[role].email, fx.password)
  }
  const content = minimalBundleContent()
  planVersionId = (
    await fx.payload.create({
      collection: 'lesson-bundle-versions',
      overrideAccess: true,
      data: {
        ...content,
        lessons: content.lessons.map((lesson, index) => ({ ...lesson, number: index + 1 })),
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.5',
        title: `${MARK}Numbered lessons`,
      } as never,
    })
  ).id
  otherSubstrandVersionId = (
    await fx.payload.create({
      collection: 'lesson-bundle-versions',
      overrideAccess: true,
      data: {
        ...content,
        meta: { ...content.meta, substrand_id: `${content.meta.substrand_id}.9` },
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.6',
        title: `${MARK}Another sub-strand`,
      } as never,
    })
  ).id
  deckId = (
    await fx.payload.create({
      collection: 'decks',
      data: {
        title: `${MARK}Lesson 1 deck`,
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: content.meta.substrand_id,
        lessonNumber: 1,
        importFingerprint: `${MARK}presentation-sharing`,
      },
    })
  ).id
  deckVersionId = (
    await fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck: deckId,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.2',
        author: fx.users.editor.id,
        spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
      },
    })
  ).id
  await fx.payload.update({
    collection: 'decks',
    id: deckId,
    data: { officialVersion: deckVersionId },
  })
  const deckVersion = await fx.payload.findByID({
    collection: 'deck-versions',
    id: deckVersionId,
    depth: 0,
  })
  deckAuthorId = relId(deckVersion.author)!
  deckSemver = deckVersion.semver!
  const renderPlan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}PDF ZIP`, subjectGrade: fx.subjectGrade.id },
  })
  const renderContent = minimalBundleContent()
  renderPlanVersionId = (
    await fx.payload.create({
      collection: 'lesson-bundle-versions',
      overrideAccess: true,
      data: {
        ...renderContent,
        lessons: renderContent.lessons.map((lesson, index) => ({ ...lesson, number: index + 1 })),
        lessonPlan: renderPlan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.0',
        title: `${MARK}PDF ZIP v1.0.0`,
      } as never,
    })
  ).id
  await fx.payload.update({
    collection: 'lesson-plans',
    id: renderPlan.id,
    data: { officialVersion: renderPlanVersionId },
  })
  const upload = aresUploadRequest(new URL(url('/')).origin, {
    Authorization: `JWT ${tokens.subjectAdmin}`,
  })
  await importDeckFixture(upload, [await deckUploadZip({ 1: pilotDeckSpec() })], renderPlan.id)
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: planVersionId },
  })
  // The plan's Official version names the plan in the label.
  label = `${content.meta.substrand_name} · Lesson 1 presentation (${deckVersion.semver})`
}, 60_000)

afterAll(async () => {
  if (!fx) return
  await clearPostingCaps(fx.payload, Object.values(fx.users))
  await fx.teardown()
})

describe('POST /api/decks/:id/email — one presentation', () => {
  const path = (query: string, id: number = deckId) => `/api/decks/${id}/email?${query}`
  const ok = () => `planVersion=${planVersionId}&deckVersion=${deckVersionId}&as=pptx`

  it('without a session → 401', async () => {
    expect((await post(path(ok()), undefined, { to: to('deck-anon') })).status).toBe(401)
  })

  it('a bad recipient or format → 400, nothing queued', async () => {
    expect((await post(path(ok()), 'teacher', { to: 'not-an-email' })).status).toBe(400)
    for (const as of ['aids', '']) {
      const query = `planVersion=${planVersionId}&deckVersion=${deckVersionId}&as=${as}`
      expect((await post(path(query), 'teacher', { to: to('deck-bad') })).status, as).toBe(400)
    }
    expect(await emailJob(to('deck-bad'))).toBeUndefined()
  })

  it.each([
    ['an unknown presentation', () => path(ok(), missing)],
    [
      'an unknown presentation version',
      () => path(`planVersion=${planVersionId}&deckVersion=${missing}&as=pdf`),
    ],
    [
      'an unknown lesson plan version',
      () => path(`planVersion=${missing}&deckVersion=${deckVersionId}&as=pdf`),
    ],
    [
      'a lesson plan version without that lesson',
      () => path(`planVersion=${otherSubstrandVersionId}&deckVersion=${deckVersionId}&as=pdf`),
    ],
  ])('%s → 404, nothing queued', async (_, target) => {
    expect((await post(target(), 'teacher', { to: to('deck-missing') })).status).toBe(404)
    expect(await emailJob(to('deck-missing'))).toBeUndefined()
  })

  it.skipIf(!smtpConfigured)('a teacher emails it → 202 and the job names it', async () => {
    const response = await post(path(ok()), 'teacher', { to: to('deck-sent') })
    expect(response.status).toBe(202)
    expect((await emailJob(to('deck-sent')))?.input).toMatchObject({
      versionId: planVersionId,
      deckVersionId,
      kind: 'pptx',
      requestedByUserId: fx.users.teacher.id,
    })
  })

  it.skipIf(smtpConfigured)('without SMTP → 503 for a valid request', async () => {
    expect((await post(path(ok()), 'teacher', { to: to('deck-nosmtp') })).status).toBe(503)
  })
})

describe('all presentations as PDF', () => {
  const path = (id: number, as = 'pdf') => `/api/lesson-plan-presentations/${id}/email?as=${as}`

  it('without a session → 401', async () => {
    expect((await post(path(planVersionId), undefined, { to: to('all-anon') })).status).toBe(401)
  })

  it('emailing as PowerPoint → 400', async () => {
    expect(
      (await post(path(planVersionId, 'pptx'), 'subjectAdmin', { to: to('all-bad') })).status,
    ).toBe(400)
    expect(await emailJob(to('all-bad'))).toBeUndefined()
  })

  it('download preparation and download succeed only as PDF', async () => {
    const pptx = `/api/lesson-plan-presentations/${planVersionId}?as=pptx`
    expect(
      (
        await fetch(url(pptx), {
          method: 'POST',
          headers: { Authorization: `JWT ${tokens.subjectAdmin}` },
        })
      ).status,
    ).toBe(400)
    expect(
      (await fetch(url(pptx), { headers: { Authorization: `JWT ${tokens.subjectAdmin}` } })).status,
    ).toBe(400)

    const pdf = `/api/lesson-plan-presentations/${renderPlanVersionId}?as=pdf`
    const prepared = await fetch(url(pdf), {
      method: 'POST',
      headers: { Authorization: `JWT ${tokens.subjectAdmin}` },
    })
    expect(prepared.status, await prepared.clone().text()).toBe(200)
    const downloaded = await fetch(url(pdf), {
      headers: { Authorization: `JWT ${tokens.subjectAdmin}` },
    })
    expect(downloaded.status).toBe(200)
    expect(downloaded.headers.get('content-type')).toBe('application/zip')
  }, 120_000)

  it.each([
    ['an unknown lesson plan version', () => missing],
    ['a version with no presentations shown', () => otherSubstrandVersionId],
  ])('%s → 404, nothing queued', async (_, id) => {
    expect((await post(path(id()), 'subjectAdmin', { to: to('all-missing') })).status).toBe(404)
    expect(await emailJob(to('all-missing'))).toBeUndefined()
  })

  it.skipIf(!smtpConfigured)(
    'a teacher emails them → 202 and the job lists the versions',
    async () => {
      const response = await post(path(planVersionId), 'subjectAdmin', { to: to('all-sent') })
      expect(response.status).toBe(202)
      expect((await emailJob(to('all-sent')))?.input).toMatchObject({
        versionId: planVersionId,
        deckVersionIds: [deckVersionId],
        kind: 'pdf',
      })
    },
  )

  it.skipIf(smtpConfigured)('without SMTP → 503 for a valid request', async () => {
    expect((await post(path(planVersionId), 'subjectAdmin', { to: to('all-nosmtp') })).status).toBe(
      503,
    )
  })
})

describe('POST /api/messages with a presentation reference', () => {
  const message = (extra: Record<string, unknown>) => ({
    recipient: fx.users.editor.id,
    body: `${MARK}About the slides`,
    ...extra,
  })

  it('without a session → refused, nothing written', async () => {
    const before = await fx.payload.count({ collection: 'messages', overrideAccess: true })
    const response = await post('/api/messages', undefined, message({ deckVersion: deckVersionId }))
    expect([401, 403]).toContain(response.status)
    expect(await fx.payload.count({ collection: 'messages', overrideAccess: true })).toEqual(before)
  })

  it('stores the server’s label and plan, ignoring what the client sent', async () => {
    const doc = await created<Record<string, unknown>>(
      await post(
        '/api/messages',
        'teacher',
        message({ deckVersion: deckVersionId, versionLabel: 'forged', lessonPlan: missing }),
      ),
    )
    expect(relId(doc.deckVersion)).toBe(deckVersionId)
    expect(relId(doc.lessonPlan)).toBe(fx.plan.id)
    expect(relId(doc.version)).toBeNull()
    expect(doc.versionLabel).toBe(label)

    // The reply carries the same reference, chosen by the server.
    const reply = await created<Record<string, unknown>>(
      await post('/api/messages', 'editor', {
        replyTo: doc.id,
        body: `${MARK}Thanks`,
        deckVersion: missing,
      }),
    )
    expect(relId(reply.deckVersion)).toBe(deckVersionId)
    expect(reply.versionLabel).toBe(label)
  })

  it('an unknown presentation version → 400', async () => {
    const response = await post('/api/messages', 'teacher', message({ deckVersion: missing }))
    expect(response.status).toBe(400)
  })

  it.each(notIds)(
    'a presentation version of %j, not an id → 400, not a database error',
    async (id) => {
      const response = await post('/api/messages', 'teacher', message({ deckVersion: id }))
      expect(response.status).toBe(400)
    },
  )

  it('a lesson version and a presentation together → 400', async () => {
    const response = await post(
      '/api/messages',
      'teacher',
      message({ lessonPlan: fx.plan.id, version: fx.version.id, deckVersion: deckVersionId }),
    )
    expect(response.status).toBe(400)
  })
})

describe('POST /api/discussion-topics with a presentation reference', () => {
  const topic = (extra: Record<string, unknown>) => ({
    title: `${MARK}About the slides`,
    body: 'What do you think of slide 3?',
    submissionKey: crypto.randomUUID(),
    ...extra,
  })

  it('without a session → refused', async () => {
    const response = await post(
      '/api/discussion-topics',
      undefined,
      topic({ refDeckVersion: deckVersionId }),
    )
    expect([401, 403]).toContain(response.status)
  })

  it('while the forum is off → 403', async () => {
    await setForumEnabled(fx.payload, false)
    try {
      const response = await post(
        '/api/discussion-topics',
        'teacher',
        topic({ refDeckVersion: deckVersionId }),
      )
      expect(response.status).toBe(403)
    } finally {
      await setForumEnabled(fx.payload, true)
    }
  })

  it('keeps a slide and tags, and the server’s own lesson, whatever lesson was sent (issue 1192)', async () => {
    const doc = await created<Record<string, unknown>>(
      await post(
        '/api/discussion-topics',
        'teacher',
        topic({
          refDeckVersion: deckVersionId,
          refSlide: 5,
          refLesson: 99,
          refLessonKey: 'forged',
          refDeck: missing,
          createdAt: '2001-01-01T00:00:00Z',
          tags: ['mistake', 'idea'],
        }),
      ),
    )
    expect(doc).toMatchObject({ refSlide: 5, refLesson: 1, tags: ['mistake', 'idea'] })
    expect(doc.refLessonKey).not.toBe('forged')
    expect(relId(doc.refDeck)).toBe(deckId)
    expect(Math.abs(Date.parse(String(doc.createdAt)) - Date.now())).toBeLessThan(60_000)
  })

  it.each([
    ['a slide past the last one', () => ({ refDeckVersion: deckVersionId, refSlide: 999 })],
    ['slide `true`', () => ({ refDeckVersion: deckVersionId, refSlide: true })],
    ['slide "1,2"', () => ({ refDeckVersion: deckVersionId, refSlide: '1,2' })],
    ['slide "5"', () => ({ refDeckVersion: deckVersionId, refSlide: '5' })],
    ['lesson "1x"', () => ({ refVersion: planVersionId, refLesson: '1x' })],
    ['slide `[1]`', () => ({ refDeckVersion: deckVersionId, refSlide: [1] })],
    ['a tag outside a list', () => ({ refDeckVersion: deckVersionId, tags: 'mistake' })],
    ['a slide without a presentation', () => ({ refSlide: 1 })],
    [
      'a fourth tag',
      () => ({ refDeckVersion: deckVersionId, tags: ['mistake', 'unclear', 'too-long', 'idea'] }),
    ],
  ])('%s → 400 (issue 1192)', async (_name, extra) => {
    const response = await post('/api/discussion-topics', 'teacher', topic(extra()))
    expect(response.status).toBe(400)
  })

  it('the composer’s picker finds the presentation as a teacher, its author by name only (issue 1192)', async () => {
    const response = await fetch(url(presentationVersionsPath(fx.plan.id)), {
      headers: { Authorization: `JWT ${tokens.teacher}` },
    })
    const text = await response.text()
    expect(response.status, text).toBe(200)
    const { docs } = JSON.parse(text)
    expect(docs).toHaveLength(1)
    expect(docs[0]).toMatchObject({
      id: deckVersionId,
      semver: deckSemver,
      deck: { id: deckId, lessonNumber: 1 },
      author: { id: deckAuthorId, name: fx.users.editor.name },
    })
    expect(docs[0].spec.slides).toHaveLength(pilotDeckSpec().slides.length)
    expect(text).not.toContain(fx.users.editor.email)
  })

  it('stores the server’s reference and invites the presentation version’s author', async () => {
    const doc = await created<Record<string, unknown>>(
      await post(
        '/api/discussion-topics',
        'teacher',
        topic({ refDeckVersion: deckVersionId, refLabel: 'forged', refPlan: missing }),
      ),
    )
    expect(relId(doc.refDeckVersion)).toBe(deckVersionId)
    expect(relId(doc.refVersion)).toBeNull()
    expect(relId(doc.refPlan)).toBe(fx.plan.id)
    expect(doc.refLabel).toBe(label)
    const { docs } = await fx.payload.find({
      collection: 'discussion-participation',
      where: { topic: { equals: doc.id } },
      overrideAccess: true,
      depth: 0,
    })
    expect(
      docs.map((row) => [relId(row.user), row.lastReadSeq]).sort((a, b) => a[0]! - b[0]!),
    ).toEqual(
      [
        [fx.users.teacher.id, 0],
        [deckAuthorId, -1],
      ].sort((a, b) => a[0]! - b[0]!),
    )
  })

  it.each(notIds)(
    'a presentation version of %j, not an id → 400, not a database error',
    async (id) => {
      const response = await post(
        '/api/discussion-topics',
        'teacher',
        topic({ refDeckVersion: id }),
      )
      expect(response.status).toBe(400)
    },
  )

  it('an unknown presentation version → 400', async () => {
    const response = await post(
      '/api/discussion-topics',
      'teacher',
      topic({ refDeckVersion: missing }),
    )
    expect(response.status).toBe(400)
  })

  it('a lesson version and a presentation together → 400', async () => {
    const response = await post(
      '/api/discussion-topics',
      'teacher',
      topic({ refVersion: fx.version.id, refDeckVersion: deckVersionId }),
    )
    expect(response.status).toBe(400)
  })
})

describe('POST /api/discussion-replies with a presentation reference', () => {
  let topicId: number
  beforeAll(async () => {
    topicId = (await createTopicAs(fx.payload, fx.users.teacher)).id
  })
  const reply = (extra: Record<string, unknown>) => ({
    topic: topicId,
    body: 'Slide 3 needs a clearer diagram.',
    submissionKey: crypto.randomUUID(),
    joinedAtSeq: 0,
    ...extra,
  })

  it('without a session → refused, nothing written', async () => {
    const response = await post(
      '/api/discussion-replies',
      undefined,
      reply({ refDeckVersion: deckVersionId }),
    )
    expect([401, 403]).toContain(response.status)
  })

  it('while the forum is off → 403', async () => {
    await setForumEnabled(fx.payload, false)
    try {
      const response = await post(
        '/api/discussion-replies',
        'editor',
        reply({ refDeckVersion: deckVersionId }),
      )
      expect(response.status).toBe(403)
    } finally {
      await setForumEnabled(fx.payload, true)
    }
  })

  it('stores the server’s reference, ignoring the label and plan the client sent', async () => {
    const doc = await created<Record<string, unknown>>(
      await post(
        '/api/discussion-replies',
        'editor',
        reply({ refDeckVersion: deckVersionId, refLabel: 'forged', refPlan: missing }),
      ),
    )
    expect(relId(doc.refDeckVersion)).toBe(deckVersionId)
    expect(relId(doc.refVersion)).toBeNull()
    expect(relId(doc.refPlan)).toBe(fx.plan.id)
    expect(doc.refLabel).toBe(label)
  })

  it('an unknown presentation version → 400, nothing written', async () => {
    const response = await post(
      '/api/discussion-replies',
      'editor',
      reply({ refDeckVersion: missing }),
    )
    expect(response.status).toBe(400)
    expect(
      await fx.payload.count({
        collection: 'discussion-replies',
        where: { refDeckVersion: { equals: missing } },
        overrideAccess: true,
      }),
    ).toEqual({ totalDocs: 0 })
  })

  it('a lesson version and a presentation together → 400', async () => {
    const response = await post(
      '/api/discussion-replies',
      'editor',
      reply({ refVersion: fx.version.id, refDeckVersion: deckVersionId }),
    )
    expect(response.status).toBe(400)
  })
})
