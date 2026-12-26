/**
 * The presentation Compare page over the wire (issue 1302): it opens for exactly the people who can
 * read the presentation's versions. The slide text and the page's parts are `deckCompare.spec.ts` and
 * `deckComparePage.spec.tsx`.
 */
import { afterAll, beforeAll, expect, it } from 'vitest'

import { storeDeckSpec } from '../../src/decks/storage'
import type { DeckVersion } from '../../src/payload-types'
import { MARK, setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const GONE = 'A version in this comparison is no longer available.'
const NOTE = 'Give every pair a hand lens.'

let fx: RoleFixture
const token: Partial<Record<RoleKey, string>> = {}
let deckId: number
let official: number
let edited: number
let deleted: number

const get = (query = '', role?: RoleKey) =>
  fetch(url(`/decks/${deckId}/compare${query}`), {
    redirect: 'manual',
    headers: role ? { Cookie: `payload-token=${token[role]}` } : {},
  })

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of ['siteAdmin', 'subjectAdmin', 'editor', 'teacher'] as const)
    token[role] = await login(fx.users[role].email, fx.password)
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      title: `${MARK}Compare deck`,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: fx.version.meta!.substrand_id!,
      lessonNumber: 1,
      importFingerprint: `${MARK}deck-compare-http`,
    },
  })
  deckId = deck.id
  const version = async (semver: string, say?: string) => {
    const spec = storeDeckSpec(pilotDeckSpec()) as NonNullable<DeckVersion['spec']>
    if (say) spec.slides![2]!.notes!.say![0]!.value = say
    const { id } = await fx.payload.create({
      collection: 'deck-versions',
      data: { deck: deckId, subjectGrade: fx.subjectGrade.id, semver, spec },
    })
    return id
  }
  official = await version('1.0.0')
  edited = await version('1.0.1', NOTE)
  deleted = await version('1.0.2')
  await fx.payload.update({
    collection: 'decks',
    id: deckId,
    data: { officialVersion: official },
  })
  await fx.payload.delete({ collection: 'deck-versions', id: deleted })
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

it('is not found for a signed-out person, with or without version ids', async () => {
  expect((await get()).status).toBe(404)
  expect((await get(`?from=${official}&to=${edited}`)).status).toBe(404)
})

it('is not found for a teacher who can read only the Official version, and shows them no edited text', async () => {
  expect((await get('', 'teacher')).status).toBe(404)
  // Naming the version they cannot read says no more than for one that was deleted.
  const html = await (await get(`?from=${official}&to=${edited}`, 'teacher')).text()
  expect(html).toContain(GONE)
  expect(html).not.toContain('hand lens')
  // With no Official version there is nothing they can read at all.
  await fx.payload.update({ collection: 'decks', id: deckId, data: { officialVersion: null } })
  try {
    expect((await get(`?from=${official}&to=${edited}`, 'teacher')).status).toBe(404)
  } finally {
    await fx.payload.update({
      collection: 'decks',
      id: deckId,
      data: { officialVersion: official },
    })
  }
})

it.each(['editor', 'subjectAdmin', 'siteAdmin'] as const)('renders for %s', async (role) => {
  const response = await get(`?from=${official}&to=${edited}`, role)
  expect(response.status).toBe(200)
  const html = await response.text()
  expect(html).toContain('1 changed area')
  expect(html).toContain('href="#cmp-presentation-slide-3"')
  expect(html).toMatch(/data-match-type="create">[^<]*hand/)
})

it('says a deleted version is no longer available and compares nothing', async () => {
  const response = await get(`?from=${official}&to=${deleted}`, 'editor')
  expect(response.status).toBe(200)
  const html = await response.text()
  expect(html).toContain(GONE)
  expect(html).not.toContain('compare-grid')
})
