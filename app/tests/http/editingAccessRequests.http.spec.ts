import { afterAll, beforeAll, expect, it } from 'vitest'

import type { PendingTeacher } from '../../src/lib/teachingGrid.js'
import { MARK, setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures.js'
import { login, url } from '../helpers/httpWire.js'

let fx: RoleFixture
let otherGrade: number
const tokens = new Map<RoleKey, string>()
const endpoint = '/api/editing-access-requests'

const wire = (suffix: string, role?: RoleKey, body?: object) =>
  fetch(url(endpoint + suffix), {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(role ? { Authorization: `JWT ${tokens.get(role)}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })

const submit = (ids: number[], role?: RoleKey) => wire('/submit', role, { subjectGradeIds: ids })
const list = (role?: RoleKey) => wire('/pending', role)
const approve = (ids: number[], role?: RoleKey) =>
  wire('/decide', role, { action: 'approve', requestIds: ids })

async function pending(role: RoleKey): Promise<PendingTeacher[]> {
  const response = await list(role)
  expect(response.status).toBe(200)
  return ((await response.json()) as { teachers: PendingTeacher[] }).teachers
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  const subject = await fx.payload.create({ collection: 'subjects', data: { name: `${MARK}Math` } })
  otherGrade = (
    await fx.payload.create({
      collection: 'subject-grades',
      data: { subject: subject.id, grade: 12 },
    })
  ).id
  for (const role of ['teacher', 'editor', 'subjectAdmin', 'siteAdmin'] as const) {
    tokens.set(role, await login(fx.users[role].email, fx.password))
  }
})

afterAll(async () => {
  await fx?.teardown()
})

it('requires sign-in for submit, list and decide', async () => {
  for (const response of await Promise.all([submit([otherGrade]), list(), approve([1])])) {
    expect(response.status).toBe(401)
  }
})

it('rejects foreign ownership and loose ids, and gives 404 for unknown grades', async () => {
  for (const field of ['userId', 'requester']) {
    const response = await wire('/submit', 'teacher', {
      [field]: fx.users.editor.id,
      subjectGradeIds: [otherGrade],
    })
    expect(response.status).toBe(403)
  }
  for (const id of [0, true, '1', {}, 2147483648]) {
    expect((await wire('/submit', 'teacher', { subjectGradeIds: [id] })).status).toBe(400)
  }
  expect((await submit([otherGrade, 2147483647], 'teacher')).status).toBe(404)
  expect((await pending('siteAdmin')).find(({ id }) => id === fx.users.teacher.id)).toBeUndefined()
})

it('gives scoped administrators only their requests and refuses a mixed-scope decision atomically', async () => {
  const teacherId = fx.users.teacher.id
  expect((await submit([fx.subjectGrade.id, otherGrade], 'teacher')).status).toBe(200)
  expect((await submit([otherGrade], 'editor')).status).toBe(200)
  for (const role of ['teacher', 'editor'] as const) {
    expect((await list(role)).status).toBe(403)
    expect((await approve([1], role)).status).toBe(403)
  }
  const own = (await pending('subjectAdmin')).find(({ id }) => id === teacherId)!
  expect(own.email).toBeUndefined()
  expect(own.requests.map(({ subjectGradeId }) => subjectGradeId)).toEqual([fx.subjectGrade.id])
  expect((await pending('subjectAdmin')).some(({ id }) => id === fx.users.editor.id)).toBe(false)

  const all = (await pending('siteAdmin')).find(({ id }) => id === teacherId)!
  expect(all.email).toBe(fx.users.teacher.email)
  expect(all.requests).toHaveLength(2)
  expect(
    (
      await approve(
        all.requests.map(({ id }) => id),
        'subjectAdmin',
      )
    ).status,
  ).toBe(403)
  for (const role of ['subjectAdmin', 'siteAdmin'] as const) {
    expect((await approve([own.requests[0].id, 2147483647], role)).status).toBe(404)
  }
  expect((await pending('siteAdmin')).find(({ id }) => id === teacherId)).toEqual(all)

  expect((await approve([own.requests[0].id], 'subjectAdmin')).status).toBe(200)
  const remaining = (await pending('siteAdmin')).find(({ id }) => id === teacherId)!
  expect(remaining.requests.map(({ subjectGradeId }) => subjectGradeId)).toEqual([otherGrade])
  expect((await approve([remaining.requests[0].id], 'siteAdmin')).status).toBe(200)
  expect((await pending('siteAdmin')).some(({ id }) => id === teacherId)).toBe(false)
})

it('keeps the generic collection API closed', async () => {
  const admin = (await pending('siteAdmin')).find(({ id }) => id === fx.users.editor.id)!
  const id = admin.requests[0].id
  expect((await wire('', 'teacher')).status).toBe(403)
  expect(
    (
      await wire('', 'teacher', {
        requester: fx.users.editor.id,
        subjectGrade: otherGrade,
        status: 'approved',
      })
    ).status,
  ).toBe(403)
  const response = await fetch(url(`${endpoint}/${id}`), {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `JWT ${tokens.get('siteAdmin')}`,
    },
    body: JSON.stringify({ status: 'approved' }),
  })
  expect([403, 404]).toContain(response.status)
})
