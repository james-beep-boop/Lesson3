import { createLocalReq } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { listPersonalVersions } from '../../src/lib/personalVersions'
import { deckSeries } from '../../src/lib/versionSeries'
import { createUserVerified, MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { setupPresentationVersions } from '../helpers/presentationFavorites'

let fx: RoleFixture

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

const star = (role: 'editor' | 'teacher', versionId: number) =>
  fx.payload.create({
    collection: 'favorites',
    data: { deckVersion: versionId, user: fx.users[role].id },
    user: fx.users[role],
    overrideAccess: false,
    depth: 0,
  })

it('follows the new Official for a reader and keeps a teacher’s own pinned version', async () => {
  const slides = await setupPresentationVersions(fx)
  const pinned = await star('editor', slides.first.id)
  const follower = await star('teacher', slides.first.id)

  await slides.setOfficial(slides.second.id)
  expect(await slides.favorites()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: pinned.id, deckVersion: slides.first.id }),
      expect.objectContaining({ id: follower.id, deckVersion: slides.second.id }),
    ]),
  )

  const user = fx.users.editor
  const req = await createLocalReq({ user }, fx.payload)
  const saved = await listPersonalVersions(req, user, deckSeries)
  expect(saved).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: slides.first.id,
        presentationFavorite: {
          id: pinned.id,
          round: 1,
          official: expect.objectContaining({ id: slides.second.id, semver: '1.0.2' }),
        },
      }),
    ]),
  )

  await fx.payload.delete({ collection: 'deck-versions', id: slides.first.id })
  expect(await slides.favorites()).toMatchObject([
    { id: follower.id, deckVersion: slides.second.id },
  ])
})

it('removes presentation favorites when the whole presentation is deleted', async () => {
  const slides = await setupPresentationVersions(fx, 2)
  await star('teacher', slides.first.id)
  await star('editor', slides.second.id)
  await fx.payload.delete({ collection: 'decks', id: slides.deck.id })
  expect(await slides.favorites()).toEqual([])
})

it('removes presentation favorites when their owner is deleted', async () => {
  const slides = await setupPresentationVersions(fx, 3)
  const user = await createUserVerified(fx.payload, {
    email: `${MARK.toLowerCase()}deck-star@example.com`,
    name: `${MARK}Presentation reader`,
    password: fx.password,
  })
  const removed = await fx.payload.create({
    collection: 'favorites',
    data: { deckVersion: slides.first.id, user: user.id },
    user,
    overrideAccess: false,
  })
  const kept = await star('teacher', slides.first.id)

  await fx.payload.delete({ collection: 'users', id: user.id })
  const favorites = await slides.favorites()
  expect(favorites).toMatchObject([{ id: kept.id }])
  expect(favorites.find(({ id }) => id === removed.id)).toBeUndefined()
})
