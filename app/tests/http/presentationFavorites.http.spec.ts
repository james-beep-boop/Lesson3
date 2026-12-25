import { afterAll, beforeAll, expect, it } from 'vitest'

import type { Favorite } from '../../src/payload-types'
import { clearLoginTargetBudget } from '../helpers/db'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'
import { setupPresentationVersions } from '../helpers/presentationFavorites'

let fx: RoleFixture
let slides: Awaited<ReturnType<typeof setupPresentationVersions>>
let other: typeof slides
let teacherToken: string
let editingToken: string

beforeAll(async () => {
  fx = await setupRoleFixture()
  slides = await setupPresentationVersions(fx)
  other = await setupPresentationVersions(fx, 2)
  teacherToken = await login(fx.users.teacher.email, fx.password)
  editingToken = await login(fx.users.editor.email, fx.password)
}, 60_000)

afterAll(async () => {
  if (!fx) return
  try {
    for (const user of [fx.users.teacher, fx.users.editor]) {
      await clearLoginTargetBudget(fx.payload, user.email)
    }
  } finally {
    await fx.teardown()
  }
})

const post = (data: object, token?: string) =>
  fetch(url('/api/favorites?depth=0'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `JWT ${token}` } : {}),
    },
    body: JSON.stringify(data),
  })

it('requires a staff sign-in and a readable presentation version', async () => {
  expect((await post({ deckVersion: slides.first.id })).status).toBe(401)
  expect((await post({ deckVersion: 2_147_483_647 }, editingToken)).status).toBe(404)
  expect((await post({ deckVersion: slides.second.id }, teacherToken)).status).toBe(404)
  expect(await slides.favorites()).toEqual([])
})

it('requires exactly one valid target', async () => {
  expect((await post({}, editingToken)).status).toBe(400)
  expect((await post({ deckVersion: 'abc' }, editingToken)).status).toBe(400)
  expect(
    (await post({ version: fx.version.id, deckVersion: slides.first.id }, editingToken)).status,
  ).toBe(400)
  expect(await slides.favorites()).toEqual([])
})

it('moves only the caller’s star, deriving its owner and presentation on the server', async () => {
  const favorite = async (id: number, token: string, extra = {}) => {
    const res = await post({ deckVersion: id, ...extra }, token)
    const body = (await res.json()) as { doc: Favorite }
    expect(res.status, JSON.stringify(body)).toBe(201)
    return body.doc
  }
  const teacherStar = await favorite(slides.first.id, teacherToken)
  const otherStar = await favorite(other.first.id, editingToken)
  await favorite(slides.first.id, editingToken)
  const moved = await favorite(slides.second.id, editingToken, {
    user: fx.users.teacher.id,
    deck: other.deck.id,
  })
  expect(moved).toMatchObject({
    user: fx.users.editor.id,
    deck: slides.deck.id,
    deckVersion: slides.second.id,
  })

  const mine = await fetch(url(`/api/favorites/${moved.id}`), {
    headers: { Authorization: `JWT ${teacherToken}` },
  })
  expect(mine.status).toBe(404)
  const deletion = await fetch(url(`/api/favorites/${moved.id}`), {
    method: 'DELETE',
    headers: { Authorization: `JWT ${teacherToken}` },
  })
  expect(deletion.status).toBe(403)
  expect((await slides.favorites()).map(({ id }) => id).sort()).toEqual(
    [teacherStar.id, moved.id].sort(),
  )
  expect(await other.favorites()).toMatchObject([{ id: otherStar.id }])
})

it('keeps one star when two versions of a presentation are starred at once', async () => {
  const responses = await Promise.all(
    [slides.first.id, slides.second.id].map((deckVersion) => post({ deckVersion }, editingToken)),
  )
  expect(responses.map(({ status }) => status)).toEqual([201, 201])
  const stars = (await slides.favorites()).filter(({ user }) => user === fx.users.editor.id)
  expect(stars).toHaveLength(1)
  expect([slides.first.id, slides.second.id]).toContain(stars[0]?.deckVersion)
})
