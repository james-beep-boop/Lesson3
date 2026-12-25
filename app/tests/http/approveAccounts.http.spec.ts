import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { login, url } from '../helpers/httpWire.js'
import {
  createUserVerified,
  deleteUserFixture,
  MARK,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures.js'

const roles = [
  ['teacher', 'Teacher'],
  ['editor', 'Teacher with editing access'],
  ['subjectAdmin', 'Subject-grade administrator'],
] as const
const tokens = new Map<RoleKey, string>()
const pendingIds: number[] = []
let fx: RoleFixture

const approve = (ids: unknown, role?: RoleKey) =>
  fetch(url('/api/users/approve-accounts'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(role ? { Authorization: `JWT ${tokens.get(role)}` } : {}),
    },
    body: JSON.stringify({ ids }),
  })

const read = (id: number) => fx.payload.findByID({ collection: 'users', id, depth: 0 })

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of ['siteAdmin', ...roles.map(([key]) => key)] as const) {
    tokens.set(role, await login(fx.users[role].email, fx.password))
  }
  for (let i = 0; i < 3; i++) {
    const user = await createUserVerified(fx.payload, {
      name: `${MARK} Pending teacher ${i}`,
      email: `${MARK.toLowerCase()}${randomUUID()}@example.test`,
      password: fx.password,
      _verified: false,
    })
    pendingIds.push(user.id)
  }
})

afterAll(async () => {
  if (!fx) return
  try {
    for (const id of pendingIds) await deleteUserFixture(fx.payload, id)
  } finally {
    await fx.teardown()
  }
})

describe('bulk account approval', () => {
  it('requires sign-in', async () => {
    expect((await approve(pendingIds)).status).toBe(401)
  })

  for (const [role, label] of roles) {
    it(`refuses a ${label}`, async () => {
      expect((await approve(pendingIds, role)).status).toBe(403)
    })
  }

  for (const ids of [[], [false], ['1'], [1.5], [-1], [2147483648]]) {
    it(`refuses an empty or invalid selection (${JSON.stringify(ids)})`, async () => {
      expect((await approve(ids, 'siteAdmin')).status).toBe(400)
    })
  }

  it('returns 404 and changes nothing if any account is missing', async () => {
    const response = await approve([pendingIds[0], 2147483647], 'siteAdmin')
    expect(response.status).toBe(404)
    for (const id of pendingIds) expect((await read(id))._verified).toBe(false)
  })

  it('allows the Site Administrator to approve exactly the chosen accounts and retry safely', async () => {
    const [first, second, other] = pendingIds as [number, number, number]
    expect((await approve([first, second, first], 'siteAdmin')).status).toBe(200)
    expect((await approve([first, second], 'siteAdmin')).status).toBe(200)
    expect((await read(first))._verified).toBe(true)
    expect((await read(second))._verified).toBe(true)
    expect((await read(other))._verified).toBe(false)
  })
})
