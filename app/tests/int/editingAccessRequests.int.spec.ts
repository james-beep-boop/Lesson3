import { randomUUID } from 'node:crypto'
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { editingAccessEndpoints } from '../../src/endpoints/editingAccessRequests.js'
import { requestEditingEndpoint } from '../../src/endpoints/requestEditing.js'
import { assignEditorEndpoint } from '../../src/endpoints/userAssignments.js'
import { countWaitingForApproval } from '../../src/lib/awaitingApproval.js'
import { hasPendingEditingRequest, loadTeachingGrid } from '../../src/lib/editingAccessRequests.js'
import type { User } from '../../src/payload-types.js'
import {
  createUserVerified,
  MARK,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures.js'
import { jsonBody } from '../helpers/fakeReq'

let fx: RoleFixture
let anotherGrade: number
let grade10: number
let grade9: number

const user = () =>
  createUserVerified(fx.payload, {
    email: `${MARK.toLowerCase()}${randomUUID()}@example.com`,
    name: `${MARK} Teacher`,
    password: fx.password,
    teachingGridCompleted: false,
  })

const stored = async (id: number) =>
  (
    await fx.payload.find({
      collection: 'editing-access-requests',
      where: { requester: { equals: id } },
      pagination: false,
      sort: 'id',
      depth: 0,
    })
  ).docs

const readUser = (id: number) => fx.payload.findByID({ collection: 'users', id, depth: 0 })

async function call(path: string, actor: User, body: object) {
  const req = await createLocalReq({ user: actor }, fx.payload)
  Object.assign(req, jsonBody(body))
  return editingAccessEndpoints.find((endpoint) => endpoint.path === path)!.handler(req)
}

const submit = (actor: User, ids: number[]) => call('/submit', actor, { subjectGradeIds: ids })
const decide = (ids: number[], action: 'approve' | 'refuse' = 'approve', accountIds?: number[]) =>
  call('/decide', fx.users.siteAdmin, { action, requestIds: ids, accountIds })

beforeAll(async () => {
  fx = await setupRoleFixture()
  const subject = await fx.payload.create({ collection: 'subjects', data: { name: `${MARK}Math` } })
  const grade = async (subjectId: number, grade: number) =>
    (await fx.payload.create({ collection: 'subject-grades', data: { subject: subjectId, grade } }))
      .id
  anotherGrade = await grade(subject.id, 12)
  grade10 = await grade(subject.id, 10)
  grade9 = await grade(subject.id, 9)
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

it('refuses unavailable and unknown cells without recording the other ticks or finishing onboarding', async () => {
  const teacher = await user()
  for (const [id, status] of [
    [grade10, 409],
    [grade9, 409],
    [2147483647, 404],
  ]) {
    await expect(submit(teacher, [fx.subjectGrade.id, id])).rejects.toMatchObject({ status })
  }
  expect(await stored(teacher.id)).toEqual([])
  expect((await readUser(teacher.id)).teachingGridCompleted).toBe(false)
  const offGridPlan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Grade 9 plan`, subjectGrade: grade9 },
  })
  expect(offGridPlan.id).toBeGreaterThan(0)
  await expect(submit(teacher, [grade9])).rejects.toMatchObject({ status: 409 })

  const grid = await loadTeachingGrid(fx.payload)
  expect(grid.columns.find(({ grade }) => grade === 10)?.comingLater).toBe(true)
  await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Grade 10 plan`, subjectGrade: grade10 },
  })
  expect(
    (await loadTeachingGrid(fx.payload)).columns.find(({ grade }) => grade === 10)?.comingLater,
  ).toBe(false)
  expect((await submit(teacher, [grade10])).ok).toBe(true)
})

it('lists only subjects that have a Grade 10, 11 or 12 subject-grade (#856)', async () => {
  const noGrades = await fx.payload.create({
    collection: 'subjects',
    data: { name: `${MARK}No grades` },
  })
  const grade9Only = await fx.payload.create({
    collection: 'subjects',
    data: { name: `${MARK}Grade 9 only` },
  })
  await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: grade9Only.id, grade: 9 },
  })
  const listed = (await loadTeachingGrid(fx.payload)).rows.map(({ id }) => id)
  expect(listed).not.toContain(noGrades.id)
  expect(listed).not.toContain(grade9Only.id)
  expect(listed).toContain(fx.subject.id)
})

it('stores exactly the selected ticks once and remembers Send and Skip', async () => {
  const teacher = await user()
  const ids = [fx.subjectGrade.id, anotherGrade]
  await Promise.all([submit(teacher, [...ids, ids[0]]), submit(teacher, ids)])
  const requests = await stored(teacher.id)
  expect(requests).toHaveLength(ids.length)
  expect(requests).toEqual(
    expect.arrayContaining(
      ids.map((subjectGrade) => expect.objectContaining({ subjectGrade, status: 'pending' })),
    ),
  )
  expect((await readUser(teacher.id)).teachingGridCompleted).toBe(true)

  const skipped = await user()
  expect((await call('/submit', skipped, { subjectGradeIds: [], skip: true })).ok).toBe(true)
  expect(await stored(skipped.id)).toEqual([])
  expect((await readUser(skipped.id)).teachingGridCompleted).toBe(true)
})

it('approves several teachers, stamps the normal grant provenance and sends an approval message', async () => {
  const [first, second] = await Promise.all([user(), user()])
  const ids = [fx.subjectGrade.id, anotherGrade]
  await submit(first, ids)
  await submit(second, [anotherGrade])
  const requests = [...(await stored(first.id)), ...(await stored(second.id))]
  // Pending-account approval and the same teacher's requests may be combined in one action.
  await fx.payload.update({ collection: 'users', id: first.id, data: { _verified: false } })
  expect(
    (
      await decide(
        requests.map(({ id }) => id),
        'approve',
        [first.id],
      )
    ).ok,
  ).toBe(true)
  for (const [teacher, selected] of [
    [first, ids],
    [second, [anotherGrade]],
  ] as const) {
    const updated = await readUser(teacher.id)
    expect(updated._verified).toBe(true)
    expect(updated.assignments).toHaveLength(selected.length)
    expect(updated.assignments).toEqual(
      expect.arrayContaining(
        selected.map((subjectGrade) =>
          expect.objectContaining({
            subjectGrade,
            role: 'editor',
            grantedBy: fx.users.siteAdmin.id,
            grantedAt: expect.any(String),
          }),
        ),
      ),
    )
    const rows = await stored(teacher.id)
    expect(rows).toMatchObject(
      selected.map(() => ({
        status: 'approved',
        decidedAt: expect.any(String),
        decidedBy: fx.users.siteAdmin.id,
      })),
    )
    const { docs: messages } = await fx.payload.find({
      collection: 'messages',
      where: { recipient: { equals: teacher.id }, sender: { equals: fx.users.siteAdmin.id } },
      depth: 0,
    })
    expect(messages).toHaveLength(1)
    expect(messages[0].body).toContain('Grade 12')
    expect(messages[0].body).toContain(`${MARK}Math`)
    if (teacher.id === first.id) expect(messages[0].body).toContain(fx.subject.name)
  }
})

it('closes a refused request without a grant and rejects consent to a superseded request', async () => {
  const teacher = await user()
  await submit(teacher, [anotherGrade])
  const [original] = await stored(teacher.id)
  await decide([original.id], 'refuse')
  expect((await stored(teacher.id))[0]).toMatchObject({
    status: 'refused',
    decidedBy: fx.users.siteAdmin.id,
    decidedAt: expect.any(String),
  })
  expect((await readUser(teacher.id)).assignments ?? []).toEqual([])
  await submit(teacher, [anotherGrade])
  const [current] = await stored(teacher.id)
  expect(current).toMatchObject({ status: 'pending' })
  expect(current.id).not.toBe(original.id)
  await expect(decide([original.id])).rejects.toMatchObject({ status: 404 })
  expect((await readUser(teacher.id)).assignments ?? []).toEqual([])
})

it('rolls back the full batch if saving an approval message fails', async () => {
  const [first, second] = await Promise.all([user(), user()])
  await submit(first, [anotherGrade])
  await submit(second, [anotherGrade])
  const requests = [...(await stored(first.id)), ...(await stored(second.id))]
  const realCreate = fx.payload.create.bind(fx.payload)
  const spy = vi.spyOn(fx.payload, 'create').mockImplementation((options) => {
    if (
      options.collection === 'messages' &&
      'recipient' in options.data &&
      options.data.recipient === second.id
    ) {
      return Promise.reject(new Error('Test message failure'))
    }
    return realCreate(options)
  })
  try {
    await expect(decide(requests.map(({ id }) => id))).rejects.toThrow('Test message failure')
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'messages',
        data: expect.objectContaining({ recipient: first.id }),
      }),
    )
  } finally {
    spy.mockRestore()
  }
  for (const teacher of [first, second]) {
    expect((await readUser(teacher.id)).assignments ?? []).toEqual([])
    expect(await stored(teacher.id)).toMatchObject([{ status: 'pending' }])
  }
  expect(
    (
      await fx.payload.count({
        collection: 'messages',
        where: { recipient: { equals: first.id } },
      })
    ).totalDocs,
  ).toBe(0)
})

it('closes a pending request when the normal single grant is used', async () => {
  const teacher = await user()
  await submit(teacher, [fx.subjectGrade.id])
  const req = await createLocalReq({ user: fx.users.subjectAdmin }, fx.payload)
  req.routeParams = { id: String(teacher.id) }
  Object.assign(
    req,
    jsonBody({
      subjectGradeId: fx.subjectGrade.id,
      expectedUpdatedAt: (await readUser(teacher.id)).updatedAt,
    }),
  )
  expect((await assignEditorEndpoint.handler(req)).ok).toBe(true)
  expect(await stored(teacher.id)).toMatchObject([
    { status: 'approved', decidedBy: fx.users.subjectAdmin.id },
  ])
})

it('lets a refused teacher ask again from the lesson page that day', async () => {
  const teacher = await user()
  async function requestFromLesson() {
    const req = await createLocalReq({ user: teacher }, fx.payload)
    req.routeParams = { id: String(fx.plan.id) }
    expect((await requestEditingEndpoint.handler(req)).ok).toBe(true)
  }
  await requestFromLesson()
  const [first] = await stored(teacher.id)
  await decide([first.id], 'refuse')
  await requestFromLesson()
  const [second] = await stored(teacher.id)
  expect(second).toMatchObject({ status: 'pending', subjectGrade: fx.subjectGrade.id })
  expect(second.id).not.toBe(first.id)
  const { totalDocs } = await fx.payload.count({
    collection: 'messages',
    where: { sender: { equals: teacher.id }, recipient: { equals: fx.users.siteAdmin.id } },
  })
  expect(totalDocs).toBe(2)
})

it('counts what each administrator may approve for the Manage badge (#728)', async () => {
  const { siteAdmin, subjectAdmin, editor, teacher } = fx.users
  const count = (actor: User) => countWaitingForApproval(fx.payload, actor)
  const before = { site: await count(siteAdmin), subject: await count(subjectAdmin) }
  const [first, second] = await Promise.all([user(), user()])
  // fx.subjectGrade is the subject admin's own; anotherGrade is a different subject-grade.
  await submit(first, [fx.subjectGrade.id, anotherGrade])
  await submit(second, [anotherGrade])
  await fx.payload.update({ collection: 'users', id: second.id, data: { _verified: false } })

  expect(await count(siteAdmin)).toBe(before.site + 3 + 1)
  expect(await count(subjectAdmin)).toBe(before.subject + 1)
  expect(await count(editor)).toBe(0)
  expect(await count(teacher)).toBe(0)

  const firstRows = await stored(first.id)
  const own = (id: number) => firstRows.find(({ subjectGrade }) => subjectGrade === id)!.id
  await decide([own(fx.subjectGrade.id)], 'refuse')
  await decide(
    (await stored(second.id)).map(({ id }) => id),
    'approve',
    [second.id],
  )
  expect(await count(subjectAdmin)).toBe(before.subject)
  expect(await count(siteAdmin)).toBe(before.site + 1)
  await decide([own(anotherGrade)])
  expect(await count(siteAdmin)).toBe(before.site)
})

it('the lesson page sees only the signed-in teacher’s own pending request (#729)', async () => {
  const [asker, other] = await Promise.all([user(), user()])
  const pending = (actor: User, sg: number) => hasPendingEditingRequest(fx.payload, actor, sg)

  // Another teacher's pending request for the same subject-grade is not this teacher's.
  await submit(other, [fx.subjectGrade.id])
  expect(await pending(other, fx.subjectGrade.id)).toBe(true)
  expect(await pending(asker, fx.subjectGrade.id)).toBe(false)

  // The teacher's own request counts only for its own subject-grade.
  await submit(asker, [anotherGrade])
  expect(await pending(asker, anotherGrade)).toBe(true)
  expect(await pending(asker, fx.subjectGrade.id)).toBe(false)

  // Refused or approved: decided, so the button returns.
  const [asked] = await stored(asker.id)
  await decide([asked.id], 'refuse')
  expect(await pending(asker, anotherGrade)).toBe(false)
  const [theirs] = await stored(other.id)
  await decide([theirs.id])
  expect(await pending(other, fx.subjectGrade.id)).toBe(false)

  // Asking again makes it pending again.
  await submit(asker, [anotherGrade])
  expect(await pending(asker, anotherGrade)).toBe(true)
})
