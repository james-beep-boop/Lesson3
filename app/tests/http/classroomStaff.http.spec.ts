import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'

import type { User } from '../../src/payload-types'
import { clearLoginTargetBudget } from '../helpers/db'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  setupRoleFixture,
  type RoleFixture,
} from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

const STAFF = '/api/v1/classroom/staff'
const UNKNOWN = randomUUID()
let fx: RoleFixture
const tokens = new Map<keyof RoleFixture['users'], string>()
const extraUsers = new Map<number, User>()

const cookie = (token?: string) => (token ? { Cookie: `payload-token=${token}` } : undefined)
const staff = (token?: string, id?: string) =>
  fetch(url(id === undefined ? STAFF : `${STAFF}/${id}`), { headers: cookie(token) })

async function addUser(label: string, fields: Partial<User> = {}) {
  const user = await createUserVerified(fx.payload, {
    ...fields,
    name: `${MARK}${label}`,
    email: `${MARK.toLowerCase()}${label}@example.com`,
    password: fx.password,
  })
  extraUsers.set(user.id, user)
  return user
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of ['siteAdmin', 'subjectAdmin', 'teacher'] as const) {
    tokens.set(role, await login(fx.users[role].email, fx.password))
  }
})

afterAll(async () => {
  if (!fx) return
  for (const role of tokens.keys()) await clearLoginTargetBudget(fx.payload, fx.users[role].email)
  for (const user of extraUsers.values()) await deleteUserFixture(fx.payload, user.id)
  await fx.teardown()
})

it('requires sign-in for both routes', async () => {
  expect((await staff()).status).toBe(401)
  expect((await staff(undefined, UNKNOWN)).status).toBe(401)
})

it.each(['teacher', 'subjectAdmin'] as const)('refuses both routes to %s', async (role) => {
  const token = tokens.get(role)!
  expect((await staff(token)).status).toBe(403)
  expect((await staff(token, fx.users.teacher.uid!)).status).toBe(403)
  expect((await staff(token, UNKNOWN)).status).toBe(403)
})

it('returns the contract fields for every current account, including accounts that cannot sign in', async () => {
  const waiting = await addUser('waiting', { _verified: false })
  const disabled = await addUser('disabled')
  await fx.payload.update({
    collection: 'users',
    id: disabled.id,
    data: { signInDisabled: true },
    overrideAccess: true,
  })

  const token = tokens.get('siteAdmin')!
  const res = await staff(token)
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toContain('no-store')
  const body = await res.json()
  expect(Object.keys(body)).toEqual(['staff'])
  expect(body.staff).toHaveLength((await fx.payload.count({ collection: 'users' })).totalDocs)
  for (const [user, siteAdministrator, active] of [
    [fx.users.siteAdmin, true, true],
    [fx.users.subjectAdmin, false, true],
    [fx.users.teacher, false, true],
    [waiting, false, false],
    [disabled, false, false],
  ] as const) {
    const entry = { id: user.uid, name: user.name, email: user.email, siteAdministrator, active }
    expect(body.staff).toContainEqual(entry)
    const detail = await staff(token, user.uid!)
    expect(detail.status).toBe(200)
    expect(await detail.json()).toEqual(entry)
  }
})

it('answers 404 for an unknown staff ID', async () => {
  const token = tokens.get('siteAdmin')!
  expect((await staff(token, UNKNOWN)).status).toBe(404)
  expect((await staff(token, String(fx.users.teacher.id))).status).toBe(404)
})

it('resolves the last name of a deleted account without exposing its email', async () => {
  const token = tokens.get('siteAdmin')!
  const user = await addUser('leaving')
  const name = 'Jane Wanjiku'
  await fx.payload.update({ collection: 'users', id: user.id, data: { name } })
  const deleted = await fetch(url(`/api/users/${user.id}`), {
    method: 'DELETE',
    headers: cookie(token),
  })
  expect(deleted.status).toBe(200)
  extraUsers.delete(user.id)

  const detail = await staff(token, user.uid!)
  expect(detail.status).toBe(200)
  expect(detail.headers.get('cache-control')).toContain('no-store')
  expect(await detail.json()).toEqual({ id: user.uid, name, deleted: true })
  expect((await (await staff(token)).json()).staff).not.toContainEqual(
    expect.objectContaining({ id: user.uid }),
  )
  expect((await staff(tokens.get('teacher'), user.uid!)).status).toBe(403)
})
