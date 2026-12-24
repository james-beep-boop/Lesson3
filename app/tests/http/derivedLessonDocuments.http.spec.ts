import { sql } from '@payloadcms/db-postgres'
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { writeImportAttachment } from '../../src/ingest/importSupportingFiles'
import type { DerivedEffect } from '../../src/lib/derivedLessonEffects'
import { ADVISORY_LOCKS } from '../../src/lib/txDb'
import type { LessonBundleVersion } from '../../src/payload-types'
import {
  derivedLessonFixture,
  FIRST_PRESENTATION,
  QUICK_CHECK,
  SECOND_PRESENTATION,
} from '../helpers/derivedLessonFixture'
import { aresProperties, officeDocument, pdfDocument } from '../helpers/aresDocument'
import { clearLoginTargetBudget, drizzleOf } from '../helpers/db'
import {
  createUserVerified,
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'
import { stillPendingAfterWindow, whileLockHeld } from '../helpers/rowLocks'

let fx: RoleFixture
let fixture: Awaited<ReturnType<typeof derivedLessonFixture>>
let siteAdministrator: string
let administrator: string
let teacher: string
let editingTeacher: string
let otherAdministrator: string
let otherPlanId: number

beforeAll(async () => {
  fx = await setupRoleFixture()
  fixture = await derivedLessonFixture(fx)
  const signIn = async (role: 'siteAdmin' | 'subjectAdmin' | 'teacher' | 'editor') => {
    const { email } = fx.users[role]
    await clearLoginTargetBudget(fx.payload, email)
    return login(email, fx.password)
  }
  siteAdministrator = await signIn('siteAdmin')
  administrator = await signIn('subjectAdmin')
  teacher = await signIn('teacher')
  editingTeacher = await signIn('editor')
  const otherGrade = await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 11 },
  })
  const otherPlan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Other grade plan`, subjectGrade: otherGrade.id },
  })
  otherPlanId = otherPlan.id
  const other = await createUserVerified(fx.payload, {
    email: `${MARK.toLowerCase()}other-grade@example.com`,
    password: fx.password,
    name: `${MARK}Other subject-grade administrator`,
    assignments: [{ subjectGrade: otherGrade.id, role: 'subjectAdmin' }],
  })
  otherAdministrator = await login(other.email, fx.password)
}, 120_000)
afterAll(async () => {
  await fx?.teardown()
})

function save(
  source: LessonBundleVersion,
  lessons: LessonBundleVersion['lessons'],
  token: string,
  confirmation?: string,
) {
  const body = new FormData()
  body.set('data', JSON.stringify({ ...source, lessons }))
  if (confirmation) body.set('derivedConfirmation', confirmation)
  return fetch(url(`/api/lesson-bundle-versions/${source.id}/save-as-new`), {
    method: 'POST',
    headers: { Authorization: `JWT ${token}` },
    body,
  })
}

function manage(
  path: string,
  method: 'POST' | 'DELETE',
  token?: string,
  lessonNumber = 1,
  planId = fx.plan.id,
) {
  return fetch(url(`/api/${path}/removed-lesson?plan=${planId}`), {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `JWT ${token}` } : {}),
    },
    body: method === 'POST' ? JSON.stringify({ lessonNumber }) : undefined,
  })
}

it('checks the subject-grade on removed-document actions and reports missing documents', async () => {
  for (const collection of ['decks', 'supporting-files']) {
    for (const method of ['POST', 'DELETE'] as const) {
      const id = collection === 'decks' ? fixture.deckId : fixture.file.id
      expect((await manage(`${collection}/${id}`, method)).status).toBe(401)
      expect((await manage(`${collection}/${id}`, method, teacher)).status).toBe(403)
      expect((await manage(`${collection}/${id}`, method, editingTeacher)).status).toBe(403)
      expect((await manage(`${collection}/${id}`, method, otherAdministrator)).status).toBe(403)
      expect((await manage(`${collection}/2147483647`, method, teacher)).status).toBe(403)
      expect((await manage(`${collection}/2147483647`, method, otherAdministrator)).status).toBe(
        403,
      )
      if (collection === 'decks' && method === 'DELETE') {
        expect((await manage(`${collection}/${id}`, method, administrator)).status).toBe(403)
        expect((await manage(`${collection}/2147483647`, method, administrator)).status).toBe(403)
        expect((await manage(`${collection}/2147483647`, method, siteAdministrator)).status).toBe(
          404,
        )
        continue
      }
      expect(
        (await manage(`${collection}/${id}`, method, otherAdministrator, 1, otherPlanId)).status,
      ).toBe(404)
      expect((await manage(`${collection}/2147483647`, method, administrator)).status).toBe(404)
    }
  }
})

it('allows a teacher with editing access to save a title change without confirmation', async () => {
  const { source } = fixture
  const lessons = source.lessons!.map((lesson, i) =>
    i === 0 ? { ...lesson, title: 'Living cells' } : lesson,
  )
  const response = await save(source, lessons, editingTeacher)
  expect(response.status, await response.text()).toBe(200)
})

it('confirms a swap, keeps attachments on both versions, and hides removed ones until an administrator acts', async () => {
  const { source, deckId, secondDeckId, file } = fixture
  const readDeck = (id: number) => fx.payload.findByID({ collection: 'decks', id, depth: 0 })
  const readFile = () =>
    fx.payload.findByID({ collection: 'supporting-files', id: file.id, depth: 0 })
  const changed = [...source.lessons!].reverse()
  const refused = await save(source, changed, administrator)
  const warning = (await refused.json()) as {
    effects: DerivedEffect[]
    derivedConfirmation: string
  }
  expect(refused.status, JSON.stringify(warning)).toBe(409)
  expect(warning.effects.flatMap(({ documents }) => documents)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: deckId, title: FIRST_PRESENTATION, hasAids: true }),
      expect.objectContaining({ id: secondDeckId, title: SECOND_PRESENTATION, hasAids: false }),
      expect.objectContaining({ id: file.id, title: QUICK_CHECK }),
    ]),
  )
  expect((await readDeck(deckId)).lessonNumber).toBe(1)
  expect((await readFile()).lessonNumber).toBe(1)
  const renamed = [{ ...changed[0], title: 'A different change' }, changed[1]]
  expect((await save(source, renamed, administrator, warning.derivedConfirmation)).status).toBe(409)

  const confirmed = await save(source, changed, administrator, warning.derivedConfirmation)
  const saved = await confirmed.json()
  expect(confirmed.status, JSON.stringify(saved)).toBe(200)
  expect((await readDeck(deckId)).lessonNumber).toBe(2)
  expect((await readDeck(secondDeckId)).lessonNumber).toBe(1)
  expect((await readFile()).lessonNumber).toBe(2)

  const lessonPage = (version: number, viewer = editingTeacher) =>
    fetch(url(`/lessons/${fx.plan.id}?version=${version}`), {
      headers: { Cookie: `payload-token=${viewer}` },
    })
  const oldPage = await lessonPage(source.id, teacher)
  const newPage = await lessonPage(saved.id)
  expect(oldPage.status).toBe(200)
  expect(newPage.status).toBe(200)
  expect(await oldPage.text()).toMatch(/Lesson 1 presentation/)
  expect(await newPage.text()).toMatch(/Lesson 2 presentation/)
  const fallbackPage = await lessonPage(saved.id, teacher)
  expect(fallbackPage.status).toBe(200)
  expect(await fallbackPage.text()).toContain('The link you followed was to a working copy')

  const moved = await fx.payload.findByID({
    collection: 'lesson-bundle-versions',
    id: saved.id,
    depth: 0,
  })
  const remaining = moved.lessons!.slice(0, 1)
  const removalWarning = await save(moved, remaining, administrator)
  const removed = (await removalWarning.json()) as {
    effects: DerivedEffect[]
    derivedConfirmation: string
  }
  expect(removalWarning.status, JSON.stringify(removed)).toBe(409)
  expect(removed.effects).toContainEqual(
    expect.objectContaining({
      reason: expect.stringContaining('will be hidden'),
      documents: expect.arrayContaining([
        expect.objectContaining({ id: deckId, title: FIRST_PRESENTATION, hasAids: true }),
      ]),
    }),
  )
  const removal = await save(moved, remaining, administrator, removed.derivedConfirmation)
  const newest = await removal.json()
  expect(removal.status, JSON.stringify(newest)).toBe(200)
  expect((await readDeck(deckId)).lessonNumber).toBeNull()
  expect((await readFile()).lessonNumber).toBeNull()
  expect(await (await lessonPage(moved.id)).text()).not.toMatch(/Lesson 2 presentation/)
  expect(await (await lessonPage(newest.id)).text()).not.toMatch(/Lesson 2 presentation/)
  const removedFile = await fetch(url(file.url!), { headers: { Authorization: `JWT ${teacher}` } })
  expect(removedFile.status).toBe(404)

  const openManage = () =>
    fetch(url('/manage?open=other-files.unlinked'), {
      headers: { Cookie: `payload-token=${administrator}` },
    })
  const dashboard = await openManage()
  expect(dashboard.status).toBe(200)
  const html = await dashboard.text()
  expect(html).toContain('Lesson removed')
  expect(html).toContain(FIRST_PRESENTATION)
  expect(html).toContain(QUICK_CHECK)

  expect((await manage(`decks/${deckId}`, 'POST', administrator, 2)).status).toBe(409)
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: newest.id },
  })
  expect((await manage(`decks/${deckId}`, 'POST', administrator, 1)).status).toBe(409)
  expect((await manage(`supporting-files/${file.id}`, 'POST', administrator, 1)).status).toBe(200)
  expect((await readFile()).lessonNumber).toBe(1)
  expect((await manage(`decks/${deckId}`, 'DELETE', administrator)).status).toBe(403)

  const departingAdmin = await createUserVerified(fx.payload, {
    email: `${MARK.toLowerCase()}departing@example.com`,
    password: fx.password,
    name: `${MARK}Departing Site administrator`,
    roles: ['siteAdmin'],
    assignments: [{ subjectGrade: fx.subjectGrade.id, role: 'editor' }],
  })
  const departingToken = await login(departingAdmin.email, fx.password)
  const { classifier, key } = ADVISORY_LOCKS.adminCount
  const pending = await whileLockHeld(
    fx.payload,
    sql`SELECT pg_advisory_xact_lock(${classifier}, ${key})`,
    async (tx) => {
      const deleting = manage(`decks/${deckId}`, 'DELETE', departingToken)
      expect(await stillPendingAfterWindow(deleting)).toBe(true)
      await tx.execute(sql`DELETE FROM users_roles WHERE parent_id = ${departingAdmin.id}`)
      return { deleting }
    },
  )
  expect((await pending.deleting).status).toBe(403)
  expect((await readDeck(deckId)).id).toBe(deckId)
  expect((await manage(`decks/${deckId}`, 'DELETE', siteAdministrator)).status).toBe(200)
  expect(
    await fx.payload.findByID({ collection: 'decks', id: deckId, disableErrors: true }),
  ).toBeNull()

  // A separately imported legacy revision can rename a lesson without an ID we can match.
  const content = minimalBundleContent()
  const revision = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      title: `${MARK}Independent legacy revision`,
      semver: '2.0.0',
      lessons: [{ ...content.lessons[0], title: 'Living tissues and organs' }],
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: revision.id },
  })
  expect(await (await lessonPage(revision.id, teacher)).text()).not.toMatch(/Lesson 1 presentation/)
  const unmatched = await openManage()
  expect(unmatched.status).toBe(200)
  const unmatchedHtml = await unmatched.text()
  expect(unmatchedHtml).toContain('Lesson no longer matches')
  expect(unmatchedHtml).toContain(SECOND_PRESENTATION)
  expect(unmatchedHtml).toContain(QUICK_CHECK)
  expect((await manage(`decks/${secondDeckId}`, 'POST', administrator)).status).toBe(200)
  expect((await manage(`supporting-files/${file.id}`, 'POST', administrator)).status).toBe(200)
  expect(await (await lessonPage(revision.id, teacher)).text()).toMatch(/Lesson 1 presentation/)
}, 120_000)

it('reattaches every format of an ARES document, only where no other one is', async () => {
  const [moving, other] = ['ARES-D-HT121521', 'ARES-D-HT121522']
  const add = async (documentId: string, word: boolean) => {
    const properties = aresProperties({ documentId })
    const data = await (word ? officeDocument(properties) : pdfDocument(properties))
    const name = `${MARK}${documentId}.${word ? 'docx' : 'pdf'}`
    const mimetype = word
      ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      : 'application/pdf'
    const { id } = await writeImportAttachment(
      await createLocalReq({}, fx.payload),
      { lessonPlan: fx.plan.id, lessonNumber: 1, kind: 'quick-check', title: name },
      { name, mimetype, data, size: data.length },
      [],
      documentId,
    )
    return id
  }
  const formats = [await add(moving, true), await add(moving, false)]
  // As when the lesson they were for is retired.
  await drizzleOf(fx.payload).execute(sql`
    UPDATE supporting_files SET lesson_number = NULL, lesson_key = 'ares:ARES-L-HT121529'
    WHERE document_id = ${moving}`)
  const occupant = await add(other, false)
  const lessons = async () => {
    const { docs } = await fx.payload.find({
      collection: 'supporting-files',
      where: { id: { in: formats } },
      depth: 0,
    })
    return docs.map(({ lessonNumber }) => lessonNumber ?? null)
  }

  const path = `supporting-files/${formats[1]}`
  expect((await manage(path, 'POST')).status).toBe(401)
  expect((await manage(path, 'POST', teacher)).status).toBe(403)
  expect((await manage(path, 'POST', otherAdministrator)).status).toBe(403)
  const refused = await manage(path, 'POST', administrator)
  const { errors } = (await refused.json()) as { errors: { message: string }[] }
  expect(refused.status).toBe(409)
  expect(errors[0].message).toContain('already has a document of this kind from ARES')
  expect(await lessons()).toEqual([null, null])

  await fx.payload.delete({ collection: 'supporting-files', id: occupant })
  expect((await manage(path, 'POST', administrator)).status).toBe(200)
  expect(await lessons()).toEqual([1, 1])
}, 60_000)
