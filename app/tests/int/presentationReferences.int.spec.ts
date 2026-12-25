/**
 * Issue 654, in-process: messages and discussion posts reference a presentation version exactly as they
 * reference a lesson version. The reference, its plan and its label are written by the server (a
 * client's label is ignored); the presentation version's author is invited to a discussion about it; a
 * post or message holds one reference, never both; and a presentation version the caller cannot read
 * cannot be referenced, messaged or emailed.
 *
 * The tests can narrow the read rule in-process to hide a presentation's Official version.
 * The email requests go through Payload's REST router with
 * SMTP set for this process, so the routes' 202 is tested here even where the HTTP suite's app has no
 * SMTP. Requires a DB.
 */
import { handleEndpoints, type Access, type Payload, type Where } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import config from '../../src/payload.config.js'
import { loadThread } from '../../src/lib/discussionPages'
import { presentationHref } from '../../src/lib/lessonReference'
import { planVersionWithPresentation } from '../../src/lib/presentationLanding'
import { relId } from '../../src/lib/relId'
import type { DeckVersion, User } from '../../src/payload-types'
import { clearPostingCaps, createTopicAs, testSubmissionKey } from '../helpers/discussions'
import {
  MARK,
  minimalBundleContent,
  setForumEnabled,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

let fx: RoleFixture
let payload: Payload
let planVersionId: number
/** lesson number → its presentation and Official presentation version. */
const decks = new Map<number, { id: number; versionId: number }>()
let label: string
/** The recipients this file queues email for: its jobs are removed afterwards. */
const SENT_TO = ['hidden-one', 'hidden-all', 'route-anon'].map(
  (name) => `${MARK.toLowerCase()}${name}@example.com`,
)

/** Run `fn` while the caller's read access also hides one row of `collection`. */
async function hidden<T>(collection: 'deck-versions', id: number, fn: () => Promise<T>) {
  const access = payload.collections[collection].config.access
  const read = access.read as Access
  access.read = async (args) => {
    const allowed = await read(args)
    if (!allowed) return false
    const hide: Where = { id: { not_equals: id } }
    return allowed === true ? hide : { and: [allowed, hide] }
  }
  try {
    return await fn()
  } finally {
    access.read = read
  }
}

const as = (role: RoleKey) => ({ user: fx.users[role] as User, overrideAccess: false })

const message = (role: RoleKey, data: Record<string, unknown>) =>
  payload.create({
    collection: 'messages',
    data: { recipient: fx.users.editor.id, body: `${MARK}About the slides`, ...data } as never,
    ...as(role),
  })

/**
 * POST `{ to }` to `path` as `role` (or signed out) through Payload's REST router, the one the app's
 * `/api/[...slug]` route hands every request to, with a real sign-in token. So the route, the
 * session and the endpoint run as in production, with SMTP set up for this process (`withSmtp`),
 * which the HTTP suite's running app cannot be asked to have.
 */
async function postApi(path: string, role: RoleKey | null, to: string) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (role) {
    const { token } = await payload.login({
      collection: 'users',
      data: { email: fx.users[role].email, password: fx.password },
    })
    headers.set('Authorization', `JWT ${token}`)
  }
  const request = new Request(`http://localhost/api${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ to }),
  })
  return handleEndpoints({ config, request })
}

const deckEmailPath = (id: number, query: Record<string, string>) =>
  `/decks/${id}/email?${new URLSearchParams(query)}`
const allEmailPath = (planVersion: number, as = 'pdf') =>
  `/lesson-plan-presentations/${planVersion}/email?as=${as}`

/** The email job queued for `to`, if any. No job runner runs in this process, so it stays. */
async function emailJob(to: string) {
  const { docs } = await payload.find({
    collection: 'payload-jobs',
    where: { taskSlug: { equals: 'emailVersionArtifact' } },
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  return docs.find((job) => (job.input as { to?: string }).to === to)
}

/** With SMTP "set up" for this process only: the endpoint then queues rather than answering 503. */
async function withSmtp<T>(fn: () => Promise<T>) {
  const before = process.env.SMTP_HOST
  process.env.SMTP_HOST = 'smtp.invalid'
  try {
    return await fn()
  } finally {
    if (before === undefined) delete process.env.SMTP_HOST
    else process.env.SMTP_HOST = before
  }
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  payload = fx.payload
  await setForumEnabled(payload, true)
  const content = minimalBundleContent()
  const lesson = content.lessons[0]!
  planVersionId = (
    await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...content,
        lessons: [1, 2].map((number) => ({ ...lesson, number })),
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.5',
        title: `${MARK}Two lessons`,
      } as never,
    })
  ).id
  for (const lessonNumber of [1, 2]) {
    const deck = await payload.create({
      collection: 'decks',
      data: {
        title: `${MARK}Lesson ${lessonNumber} deck`,
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: content.meta.substrand_id,
        lessonNumber,
        importFingerprint: `${MARK}references-${lessonNumber}`,
      },
    })
    const version = await payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.2',
        author: fx.users.editor.id,
        spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
      },
    })
    await payload.update({
      collection: 'decks',
      id: deck.id,
      data: { officialVersion: version.id },
    })
    decks.set(lessonNumber, { id: deck.id, versionId: version.id })
  }
  label = `${content.meta.substrand_name} · Lesson 1 presentation (1.0.2)`
}, 60_000)

afterAll(async () => {
  if (!fx) return
  await clearPostingCaps(payload, Object.values(fx.users))
  for (const to of SENT_TO) {
    const job = await emailJob(to)
    if (job) await payload.delete({ collection: 'payload-jobs', id: job.id, overrideAccess: true })
  }
  await fx.teardown()
})

describe('messages', () => {
  it('store the presentation, its plan and the server’s label; a client label is ignored', async () => {
    const versionId = decks.get(1)!.versionId
    const doc = await message('teacher', { deckVersion: versionId, versionLabel: 'forged' })
    expect(relId(doc.deckVersion)).toBe(versionId)
    expect(relId(doc.lessonPlan)).toBe(fx.plan.id)
    expect(relId(doc.version)).toBeNull()
    expect(doc.versionLabel).toBe(label)
  })

  it('hold one reference: a lesson version and a presentation together are refused', async () => {
    await expect(
      message('teacher', {
        lessonPlan: fx.plan.id,
        version: fx.version.id,
        deckVersion: decks.get(1)!.versionId,
      }),
    ).rejects.toMatchObject({ status: 400 })
  })

  it('cannot reference a presentation version the sender cannot read', async () => {
    const versionId = decks.get(1)!.versionId
    const before = await payload.count({ collection: 'messages', overrideAccess: true })
    await hidden('deck-versions', versionId, async () => {
      await expect(message('teacher', { deckVersion: versionId })).rejects.toMatchObject({
        status: 400,
      })
    })
    expect(await payload.count({ collection: 'messages', overrideAccess: true })).toEqual(before)
  })
})

describe('discussions', () => {
  it('store the server’s reference, invite its author, and link to the lesson row', async () => {
    const { versionId } = decks.get(1)!
    const topic = await createTopicAs(payload, fx.users.teacher, {
      refDeckVersion: versionId,
      refLabel: 'forged',
      refPlan: 999_999,
    })
    expect(relId(topic.refDeckVersion)).toBe(versionId)
    expect(relId(topic.refVersion)).toBeNull()
    expect(relId(topic.refPlan)).toBe(fx.plan.id)
    expect(topic.refLabel).toBe(label)

    const { docs } = await payload.find({
      collection: 'discussion-participation',
      where: { topic: { equals: topic.id } },
      overrideAccess: true,
      depth: 0,
    })
    const markers = new Map(docs.map((row) => [relId(row.user), row.lastReadSeq]))
    expect(markers.get(fx.users.teacher.id)).toBe(0)
    expect(markers.get(fx.users.editor.id), 'the presentation version’s author').toBe(-1)

    const shown = {
      name: `${fx.subject.name} · Grade 12 · ${label.split(' · ')[0]} · Lesson 1`,
      detail: 'Presentation · Version 1.0.2',
    }
    const thread = await loadThread(payload, fx.users.teacher, topic.id, undefined)
    expect(thread.opening.reference).toEqual({
      label,
      ...shown,
      lessonHref: presentationHref(fx.plan.id, 1, versionId),
      compareHref: null,
      presentation: true,
    })
    // Unreadable now: the label stays and there is no link at all.
    await hidden('deck-versions', versionId, async () => {
      const after = await loadThread(payload, fx.users.teacher, topic.id, undefined)
      expect(after.opening.reference).toEqual({
        label,
        ...shown,
        lessonHref: null,
        compareHref: null,
        presentation: true,
      })
    })
  })

  it('a topic holds one reference: a lesson version and a presentation together are refused', async () => {
    await expect(
      createTopicAs(payload, fx.users.teacher, {
        refVersion: fx.version.id,
        refDeckVersion: decks.get(1)!.versionId,
      }),
    ).rejects.toMatchObject({ status: 400 })
  })

  it('cannot reference a presentation version the author cannot read', async () => {
    const versionId = decks.get(1)!.versionId
    await hidden('deck-versions', versionId, async () => {
      await expect(
        createTopicAs(payload, fx.users.teacher, { refDeckVersion: versionId }),
      ).rejects.toMatchObject({ status: 400 })
    })
  })

  it('a reply cannot reference a presentation version its author cannot read', async () => {
    const topic = await createTopicAs(payload, fx.users.teacher)
    const versionId = decks.get(1)!.versionId
    const before = await payload.count({ collection: 'discussion-replies', overrideAccess: true })
    await hidden('deck-versions', versionId, async () => {
      await expect(
        payload.create({
          collection: 'discussion-replies',
          data: {
            topic: topic.id,
            body: 'A reply',
            submissionKey: testSubmissionKey(),
            joinedAtSeq: 0,
            refDeckVersion: versionId,
          } as never,
          ...as('teacher'),
        }),
      ).rejects.toMatchObject({ status: 400 })
    })
    expect(await payload.count({ collection: 'discussion-replies', overrideAccess: true })).toEqual(
      before,
    )
  })

  it.each(['discussion-topics', 'discussion-replies'] as const)(
    'a trusted create of %s (no signed-in user) cannot hold both reference kinds either',
    async (collection) => {
      const topic = await createTopicAs(payload, fx.users.teacher)
      const both = { refVersion: fx.version.id, refDeckVersion: decks.get(1)!.versionId }
      const data =
        collection === 'discussion-topics'
          ? { title: `${MARK}System topic`, body: 'Opening post', author: fx.users.teacher.id }
          : { topic: topic.id, body: 'A reply', author: fx.users.teacher.id, seq: 1 }
      await expect(
        payload.create({ collection, data: { ...data, ...both } as never, overrideAccess: true }),
      ).rejects.toMatchObject({
        status: 400,
        message: 'Reference a lesson version or a presentation, not both.',
      })
    },
  )
})

describe('email', () => {
  it('cannot send a presentation version the caller cannot read', async () => {
    const { id, versionId } = decks.get(1)!
    const to = SENT_TO[0]!
    const query = { planVersion: String(planVersionId), deckVersion: String(versionId), as: 'pdf' }
    await withSmtp(() =>
      hidden('deck-versions', versionId, async () => {
        expect((await postApi(deckEmailPath(id, query), 'editor', to)).status).toBe(404)
      }),
    )
    expect(await emailJob(to)).toBeUndefined()
    // Readable again: queued, naming that version and the plan version it is shown with.
    const response = await withSmtp(() => postApi(deckEmailPath(id, query), 'editor', to))
    expect(response.status).toBe(202)
    expect((await emailJob(to))?.input).toMatchObject({
      versionId: planVersionId,
      deckVersionId: versionId,
      kind: 'pdf',
    })
  })

  it('leaves out of all presentations the ones the caller cannot read', async () => {
    const to = SENT_TO[1]!
    const send = () => postApi(allEmailPath(planVersionId), 'subjectAdmin', to)
    const response = await withSmtp(() => hidden('deck-versions', decks.get(2)!.versionId, send))
    expect(response.status).toBe(202)
    expect((await emailJob(to))?.input).toMatchObject({
      versionId: planVersionId,
      deckVersionIds: [decks.get(1)!.versionId],
      deckLessonNumbers: [1],
    })
  })

  it('signed out, both routes refuse with 401 and queue nothing', async () => {
    const to = SENT_TO[2]!
    const { id, versionId } = decks.get(1)!
    const query = { planVersion: String(planVersionId), deckVersion: String(versionId), as: 'pdf' }
    await withSmtp(async () => {
      expect((await postApi(deckEmailPath(id, query), null, to)).status).toBe(401)
      expect((await postApi(allEmailPath(planVersionId), null, to)).status).toBe(401)
    })
    expect(await emailJob(to)).toBeUndefined()
  })
})

describe('a presentation whose lesson the Official version does not have', () => {
  const find = (deckId: number, planId = fx.plan.id) =>
    planVersionWithPresentation(payload, { user: fx.users.editor as User, planId, deckId })

  it('is offered in the newest readable version that has its lesson', async () => {
    // The Official version's lessons carry no numbers; the retained 1.0.5 has lessons 1 and 2.
    expect(await find(decks.get(2)!.id)).toEqual({
      versionId: planVersionId,
      semver: '1.0.5',
      lessonNumber: 2,
    })
  })

  it.each([
    [6, (id: string) => ` ${id} `],
    [7, (id: string) => `${id}  `],
    [8, (id: string) => `\t${id}`],
  ])(
    'is offered in a version whose sub-strand ID has spaces around it (lesson %i)',
    async (lessonNumber, pad) => {
      // An import keeps the spaces; the lesson page and the downloads match it trimmed. Lessons are
      // numbered by position on save (`numberBundleVersionRows`), so this version has 1…lessonNumber.
      const content = minimalBundleContent()
      const version = await payload.create({
        collection: 'lesson-bundle-versions',
        data: {
          ...content,
          meta: { ...content.meta, substrand_id: pad(content.meta.substrand_id) },
          lessons: Array.from({ length: lessonNumber }, () => ({ ...content.lessons[0]! })),
          lessonPlan: fx.plan.id,
          subjectGrade: fx.subjectGrade.id,
          semver: `1.0.${lessonNumber + 10}`,
          title: `${MARK}Padded sub-strand ${lessonNumber}`,
        } as never,
      })
      const deck = await payload.create({
        collection: 'decks',
        data: {
          title: `${MARK}Lesson ${lessonNumber} deck`,
          lessonPlan: fx.plan.id,
          subjectGrade: fx.subjectGrade.id,
          substrandId: content.meta.substrand_id,
          lessonNumber,
          importFingerprint: `${MARK}references-${lessonNumber}`,
        },
      })
      expect(await find(deck.id)).toEqual({
        versionId: version.id,
        semver: `1.0.${lessonNumber + 10}`,
        lessonNumber,
      })
    },
  )

  it('is offered nowhere when no version has its lesson, or it is another plan’s', async () => {
    const lonely = await payload.create({
      collection: 'decks',
      data: {
        title: `${MARK}Lesson 9 deck`,
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: minimalBundleContent().meta.substrand_id,
        lessonNumber: 9,
        importFingerprint: `${MARK}references-9`,
      },
    })
    expect(await find(lonely.id)).toBeNull()
    expect(await find(decks.get(2)!.id, 2_147_483_647)).toBeNull()
  })
})
