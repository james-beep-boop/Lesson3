import { afterAll, beforeAll, expect, it } from 'vitest'

import { setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

let fx: RoleFixture
let grade10: number
let grade11: number
const tokens: Partial<Record<RoleKey, string>> = {}

const headers = (caller?: RoleKey) => ({
  'Content-Type': 'application/json',
  ...(caller ? { Authorization: `JWT ${tokens[caller]}` } : {}),
})

const post = (target: RoleKey, body: unknown, caller?: RoleKey) =>
  fetch(url(`/api/users/${fx.users[target].id}/teaches`), {
    method: 'POST',
    headers: headers(caller),
    body: JSON.stringify(body),
  })

const saved = async (role: RoleKey) =>
  (
    await fx.payload.findByID({
      collection: 'users',
      id: fx.users[role].id,
      depth: 0,
    })
  ).teaches ?? []

const requestsFor = (role: RoleKey) =>
  fx.payload.find({
    collection: 'editing-access-requests',
    where: { requester: { equals: fx.users[role].id } },
    depth: 0,
    pagination: false,
  })

beforeAll(async () => {
  fx = await setupRoleFixture()
  const addGrade = async (grade: number) =>
    (
      await fx.payload.create({
        collection: 'subject-grades',
        data: { subject: fx.subject.id, grade },
      })
    ).id
  grade10 = await addGrade(10)
  grade11 = await addGrade(11)
  for (const role of ['teacher', 'siteAdmin', 'subjectAdmin', 'editor'] as const) {
    tokens[role] = await login(fx.users[role].email, fx.password)
  }
})

afterAll(async () => {
  await fx?.teardown()
})

it('requires sign-in and allows only the owner of the account to save subjects', async () => {
  const body = { subjectGradeIds: [fx.subjectGrade.id] }
  expect((await post('teacher', body)).status).toBe(401)
  expect((await post('editor', body, 'teacher')).status).toBe(403)
  expect((await post('teacher', body, 'subjectAdmin')).status).toBe(403)
  expect((await post('teacher', body, 'siteAdmin')).status).toBe(403)
  expect((await post('siteAdmin', body, 'siteAdmin')).status).toBe(403)
  expect(await saved('teacher')).toEqual([])
  expect(await saved('editor')).toEqual([])
})

it('rejects unknown IDs and invalid lists without saving any subjects', async () => {
  for (const subjectGradeIds of [[fx.subjectGrade.id, 2_147_483_647], ['1'], [0], [1.5], null]) {
    const response = await post('teacher', { subjectGradeIds }, 'teacher')
    expect(response.status, JSON.stringify(subjectGradeIds)).toBe(400)
  }
  expect(await saved('teacher')).toEqual([])
  expect((await requestsFor('teacher')).docs).toEqual([])
})

it('saves the list without requesting editing access and keeps it on Skip for now', async () => {
  const subjectGradeIds = [fx.subjectGrade.id, grade10]
  const response = await post(
    'teacher',
    { subjectGradeIds: [...subjectGradeIds, grade10] },
    'teacher',
  )
  expect(response.status).toBe(200)
  expect(await saved('teacher')).toEqual(subjectGradeIds)
  expect((await requestsFor('teacher')).docs).toEqual([])

  expect((await post('teacher', { skip: true }, 'teacher')).status).toBe(200)
  expect(await saved('teacher')).toEqual(subjectGradeIds)
  expect((await requestsFor('teacher')).docs).toEqual([])
  expect((await post('teacher', { subjectGradeIds: [] }, 'teacher')).status).toBe(200)
  expect(await saved('teacher')).toEqual([])
})

it('omits subjects the teacher can edit or has already requested from the optional next step', async () => {
  for (const [subjectGrade, status] of [
    [grade10, 'pending'],
    [grade11, 'refused'],
  ] as const) {
    await fx.payload.create({
      collection: 'editing-access-requests',
      data: { requester: fx.users.editor.id, subjectGrade, status },
    })
  }
  const subjectGradeIds = [fx.subjectGrade.id, grade10, grade11]
  const response = await post('editor', { subjectGradeIds }, 'editor')
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ canAsk: [] })
  expect(await saved('editor')).toEqual(subjectGradeIds)
  expect((await requestsFor('editor')).docs.map(({ status }) => status).sort()).toEqual([
    'pending',
    'refused',
  ])
})

it('keeps saved teaching subjects private and blocks generic account edits', async () => {
  const subjectGradeIds = [fx.subjectGrade.id]
  expect((await post('teacher', { subjectGradeIds }, 'teacher')).status).toBe(200)
  const path = url(`/api/users/${fx.users.teacher.id}`)
  for (const viewer of ['teacher', 'editor', 'subjectAdmin', 'siteAdmin'] as const) {
    const response = await fetch(`${path}?depth=0`, { headers: headers(viewer) })
    expect(response.status, viewer).toBe(200)
    const doc = await response.json()
    if (viewer === 'teacher') expect(doc.teaches).toEqual(subjectGradeIds)
    else expect(doc, viewer).not.toHaveProperty('teaches')
  }
  for (const caller of ['teacher', 'subjectAdmin', 'siteAdmin'] as const) {
    const response = await fetch(path, {
      method: 'PATCH',
      headers: headers(caller),
      body: JSON.stringify({ teaches: [grade11] }),
    })
    expect(response.status, caller).toBeLessThan(500)
    expect(await saved('teacher'), caller).toEqual(subjectGradeIds)
  }
})
