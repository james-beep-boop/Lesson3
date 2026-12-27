import { sql } from '@payloadcms/db-postgres'
import { handleEndpoints } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import type { DeckCheckPosition } from '../../src/decks'
import { storeDeckSpec } from '../../src/decks/storage'
import { writeImportAttachment } from '../../src/ingest/importSupportingFiles'
import { rawToBundle } from '../../src/ingest/toBundle'
import config from '../../src/payload.config'
import { pilotV2Release, randomIdSeed, stubArt } from '../helpers/pilotV2Fixture'
import { minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { AGENTD_SANDBOX_SKIP, inAgentdSandbox } from '../helpers/agentdSandbox'
import { drizzleOf } from '../helpers/db'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const renderVersion = vi.hoisted(() => ({ bump: 0 }))
vi.mock('../../src/generator/renderVersion', async (load) => {
  const real = await load<typeof import('../../src/generator/renderVersion')>()
  return {
    ...real,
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

async function current() {
  const response = await handleEndpoints({
    config,
    request: new Request('http://localhost:3001/api/v1/classroom/current', {
      headers: { Cookie: `payload-token=${token}`, 'Sec-Fetch-Site': 'same-origin' },
    }),
  })
  expect(response.status, await response.clone().text()).toBe(200)
  return (await response.json()) as {
    units: {
      unitId: string
      lessonPlan: { tag: string }
      lessons: {
        lessonId: string
        presentation: {
          version: string
          tag: string
          matchesAresRelease: boolean
          approvedByCuration: boolean
          aresRelease: { fingerprint: string; date: string | null } | null
          ready: boolean
          checks: DeckCheckPosition[] | null
        } | null
      }[]
    }[]
  }
}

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
    const body = await current()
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

it('reads a presentation once for callers together, and again whenever its files would change', async () => {
  const { payload } = fx
  const db = drizzleOf(payload)
  const content = minimalBundleContent()
  const planVersion = await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      title: fx.plan.title,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '2.1.0',
      meta: { ...content.meta, unitId },
      lessons: [{ ...content.lessons[0]!, lessonId, number: 1 }],
    } as never,
  })
  await payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { aresUnitId: unitId, aresLessons: [{ lessonId }], officialVersion: planVersion.id },
  })
  const deck = await payload.create({
    collection: 'decks',
    data: {
      title: 'Kept tags',
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: content.meta.substrand_id,
      lessonNumber: 1,
      importFingerprint: 'fixture',
    },
  })
  const spec = pilotDeckSpec()
  const deckVersion = (semver: string) =>
    payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver,
        spec: storeDeckSpec(spec),
      } as never,
    })
  const point = (id: number) =>
    payload.update({ collection: 'decks', id: deck.id, data: { officialVersion: id } })
  const presentation = async () =>
    (await current()).units
      .find((unit) => unit.unitId === unitId)!
      .lessons.find((lesson) => lesson.lessonId === lessonId)!.presentation!
  const first = await deckVersion('1.0.0')
  await point(first.id)

  const find = vi.spyOn(payload, 'find')
  const contentReads = () =>
    find.mock.calls.filter(
      ([{ collection, select }]) =>
        collection === 'deck-versions' && select && 'spec' in select && select.spec,
    ).length
  try {
    const together = await Promise.all([presentation(), presentation(), presentation()])
    expect(together[0]).toMatchObject({
      version: '1.0.0',
      matchesAresRelease: false,
      approvedByCuration: false,
      aresRelease: null,
    })
    for (const answer of together) expect(answer).toEqual(together[0])
    expect(contentReads()).toBe(1)

    // A picture, then document IDs written to the same version by SQL, as an upload writes them.
    const [[title, data]] = await stubArt(spec)
    await writeImportAttachment(
      { payload },
      { kind: 'deck-art', lessonPlan: fx.plan.id, lessonNumber: 1, title },
      { data, name: `${title}.png`, size: data.length, mimetype: 'image/png' },
      [],
    )
    const withPicture = await presentation()
    expect(withPicture.tag).not.toBe(together[0]!.tag)
    await db.execute(sql`
      UPDATE deck_versions SET spec_documents_presentation = ${`ARES-D-${seed}02`},
        spec_documents_teacher_notes = ${`ARES-D-${seed}03`} WHERE id = ${first.id}
    `)
    const withIds = await presentation()
    expect(withIds.tag).not.toBe(withPicture.tag)
    expect(await presentation()).toEqual(withIds)
    expect(contentReads()).toBe(3)

    // Another Official version, then a newer ARES release waiting behind the first.
    const second = await deckVersion('1.0.1')
    await point(second.id)
    expect(await presentation()).toMatchObject({ version: '1.0.1' })
    expect((await presentation()).tag).not.toBe(withIds.tag)
    await point(first.id)
    await db.execute(
      sql`UPDATE deck_versions SET release_fingerprint = 'first' WHERE id = ${first.id}`,
    )
    const aresRelease = { fingerprint: 'first', date: null }
    expect(await presentation()).toEqual({ ...withIds, aresRelease, matchesAresRelease: true })
    await db.execute(
      sql`UPDATE deck_versions SET release_fingerprint = 'second' WHERE id = ${second.id}`,
    )
    expect(await presentation()).toEqual({ ...withIds, aresRelease, matchesAresRelease: false })
  } finally {
    find.mockRestore()
  }
})

it('lists both parts of an Official check once prewarm has prepared the presentation', async ({
  skip,
}) => {
  skip(inAgentdSandbox, AGENTD_SANDBOX_SKIP)
  const { payload } = fx
  const {
    plan,
    9: { spec },
  } = pilotV2Release()
  const version = await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...rawToBundle(plan),
      title: fx.plan.title,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '3.0.0',
    } as never,
  })
  await payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: {
      aresUnitId: plan.META.unitId,
      aresLessons: plan.LESSONS.map(({ lessonId }) => ({ lessonId })),
      officialVersion: version.id,
    },
  })
  const written: string[] = []
  for (const [title, data] of await stubArt(spec)) {
    await writeImportAttachment(
      { payload },
      { kind: 'deck-art', lessonPlan: fx.plan.id, lessonNumber: 9, title },
      { data, name: `${title}.png`, size: data.length, mimetype: 'image/png' },
      written,
    )
  }
  const deck = await payload.create({
    collection: 'decks',
    data: {
      title: spec.lesson_title_short,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: plan.META.substrand_id,
      lessonNumber: 9,
      importFingerprint: 'fixture',
    },
  })
  const deckVersion = await payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.0',
      spec: storeDeckSpec(spec),
    } as never,
  })
  await payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: deckVersion.id },
  })
  const presentation = async () =>
    (await current()).units
      .find(({ unitId }) => unitId === plan.META.unitId)!
      .lessons.find(({ lessonId }) => lessonId === spec.lessonId)!.presentation

  expect(await presentation()).toMatchObject({ ready: false, checks: null })
  const job = await payload.jobs.queue({
    task: 'prewarmDeckArtifacts',
    input: { deckVersionId: deckVersion.id },
  })
  await payload.jobs.runByID({ id: job.id })
  expect(await presentation()).toMatchObject({
    ready: true,
    checks: [
      { cfuId: 'C1', slide: 13, pdfPage: 10 },
      { cfuId: 'C1', slide: 14, pdfPage: 11 },
    ],
  })
}, 150_000)
