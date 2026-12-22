import { handleEndpoints } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import config from '../../src/payload.config'
import { randomIdSeed } from '../helpers/pilotV2Fixture'
import { minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

const renderVersion = vi.hoisted(() => ({ bump: 0 }))
vi.mock('../../src/generator/renderVersion', async (load) => {
  const real = await load<typeof import('../../src/generator/renderVersion')>()
  return {
    get GENERATOR_RENDER_VERSION() {
      return real.GENERATOR_RENDER_VERSION + renderVersion.bump
    },
  }
})

const seed = randomIdSeed()
const unitId = `ARES-U-${seed}00`
const lessonId = `ARES-L-${seed}01`
let fx: RoleFixture
let token: string

beforeAll(async () => {
  fx = await setupRoleFixture()
  const result = await fx.payload.login({
    collection: 'users',
    data: { email: fx.users.teacher.email, password: fx.password },
  })
  token = result.token!
}, 60_000)

afterAll(async () => {
  renderVersion.bump = 0
  await fx?.teardown()
})

it('keeps the tag stable between reads and saves, and follows the pointer and renderer', async () => {
  const content = minimalBundleContent()
  const createVersion = (semver: string) =>
    fx.payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...content,
        title: fx.plan.title,
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        semver,
        meta: { ...content.meta, unitId },
        lessons: [{ ...content.lessons[0]!, lessonId }],
      } as never,
    })
  const point = (id: number) =>
    fx.payload.update({
      collection: 'lesson-plans',
      id: fx.plan.id,
      data: {
        aresUnitId: unitId,
        aresLessons: [{ lessonId }],
        officialVersion: id,
      },
    })
  async function tag() {
    const response = await handleEndpoints({
      config,
      request: new Request('http://localhost:3001/api/v1/classroom/current', {
        headers: { Cookie: `payload-token=${token}`, 'Sec-Fetch-Site': 'same-origin' },
      }),
    })
    expect(response.status, await response.clone().text()).toBe(200)
    const body = (await response.json()) as {
      units: { unitId: string; lessonPlan: { tag: string } }[]
    }
    return body.units.find((unit) => unit.unitId === unitId)!.lessonPlan.tag
  }

  const original = await createVersion('2.0.0')
  await point(original.id)
  const initialTag = await tag()
  expect(initialTag).toBeTruthy()
  expect(await tag()).toBe(initialTag)

  const saved = await createVersion('2.0.1')
  expect(await tag()).toBe(initialTag)
  await point(saved.id)
  const savedTag = await tag()
  expect(savedTag).not.toBe(initialTag)
  await point(original.id)
  expect(await tag()).toBe(initialTag)

  renderVersion.bump = 1
  expect(await tag()).not.toBe(initialTag)
  renderVersion.bump = 0
  expect(await tag()).toBe(initialTag)
})
