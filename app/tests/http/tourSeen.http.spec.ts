/**
 * POST /api/users/:id/tour-seen over the wire (issue 730): the welcome tours a user finished or skipped,
 * remembered on the account. Only the signed-in user writes their own record (401 signed out, 403 for
 * anyone else, Site Administrators included); the generic PATCH cannot set it; other users cannot read it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { login, url } from '../helpers/httpWire'
import { setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'

let fx: RoleFixture
const tokens: Partial<Record<RoleKey, string>> = {}

const record = async (role: RoleKey) => {
  const user = await fx.payload.findByID({ collection: 'users', id: fx.users[role].id, depth: 0 })
  return {
    tourSeenAt: user.tourSeenAt ?? null,
    subjectGradeIds: (user.editingToursSeen ?? []).map((row) => row.subjectGradeId),
  }
}

const post = (target: RoleKey, body: unknown, caller?: RoleKey) =>
  fetch(url(`/api/users/${fx.users[target].id}/tour-seen`), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(caller ? { Authorization: `JWT ${tokens[caller]}` } : {}),
    },
    body: JSON.stringify(body),
  })

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of ['siteAdmin', 'editor', 'teacher'] as const)
    tokens[role] = await login(fx.users[role].email, fx.password)
})

afterAll(async () => {
  await fx?.teardown()
})

describe('tour seen over HTTP', () => {
  it('returns 401 signed out and writes nothing', async () => {
    expect((await post('teacher', { teacher: true })).status).toBe(401)
    expect(await record('teacher')).toEqual({ tourSeenAt: null, subjectGradeIds: [] })
  })

  it("returns 403 for another user's record, a Site Administrator's request included", async () => {
    expect((await post('editor', { teacher: true }, 'teacher')).status).toBe(403)
    expect(
      (await post('editor', { subjectGradeIds: [fx.subjectGrade.id] }, 'siteAdmin')).status,
    ).toBe(403)
    expect((await post('teacher', { teacher: true }, 'editor')).status).toBe(403)
    expect(await record('editor')).toEqual({ tourSeenAt: null, subjectGradeIds: [] })
    expect(await record('teacher')).toEqual({ tourSeenAt: null, subjectGradeIds: [] })
  })

  it('returns 400 for a body that names no tour', async () => {
    for (const body of [
      {},
      null,
      { teacher: false },
      { teacher: 'yes' },
      { subjectGradeIds: [] },
      { subjectGradeIds: ['1'] },
      { subjectGradeIds: [0] },
      { subjectGradeIds: 5 },
    ]) {
      expect((await post('teacher', body, 'teacher')).status, JSON.stringify(body)).toBe(400)
    }
    expect(await record('teacher')).toEqual({ tourSeenAt: null, subjectGradeIds: [] })
  })

  it('records the teacher tour for the signed-in user, once', async () => {
    const response = await post('teacher', { teacher: true }, 'teacher')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    const first = await record('teacher')
    expect(first.tourSeenAt).not.toBeNull()

    expect((await post('teacher', { teacher: true }, 'teacher')).status).toBe(200)
    expect(await record('teacher')).toEqual(first)
  })

  it('records the editing-access tour only for subject-grades the user may edit, without repeats', async () => {
    const response = await post(
      'editor',
      { teacher: true, subjectGradeIds: [fx.subjectGrade.id, fx.subjectGrade.id, 99_999_999] },
      'editor',
    )
    expect(response.status).toBe(200)
    const first = await record('editor')
    expect(first.tourSeenAt).not.toBeNull()
    expect(first.subjectGradeIds).toEqual([fx.subjectGrade.id])

    expect((await post('editor', { subjectGradeIds: [fx.subjectGrade.id] }, 'editor')).status).toBe(
      200,
    )
    expect(await record('editor')).toEqual(first)
  })

  it('cannot be set through the generic account update, by the user or a Site Administrator', async () => {
    for (const caller of ['teacher', 'siteAdmin'] as const) {
      const before = await record('teacher')
      const response = await fetch(url(`/api/users/${fx.users.teacher.id}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `JWT ${tokens[caller]}` },
        body: JSON.stringify({
          tourSeenAt: '2001-01-01T00:00:00.000Z',
          editingToursSeen: [{ subjectGradeId: fx.subjectGrade.id }],
        }),
      })
      // Payload drops fields its caller may not write; the record is what matters.
      expect(response.status, caller).toBeLessThan(500)
      expect(await record('teacher'), caller).toEqual(before)
    }
  })

  it('is readable by its own user and hidden from other teachers', async () => {
    const read = async (viewer: RoleKey, target: RoleKey) => {
      const response = await fetch(url(`/api/users/${fx.users[target].id}?depth=0`), {
        headers: { Authorization: `JWT ${tokens[viewer]}` },
      })
      expect(response.status).toBe(200)
      return response.json()
    }
    const own = await read('editor', 'editor')
    expect(own.tourSeenAt).toBeTruthy()
    expect(
      own.editingToursSeen.map((row: { subjectGradeId: number }) => row.subjectGradeId),
    ).toEqual([fx.subjectGrade.id])
    const other = await read('teacher', 'editor')
    expect(other).not.toHaveProperty('tourSeenAt')
    expect(other).not.toHaveProperty('editingToursSeen')
  })
})
