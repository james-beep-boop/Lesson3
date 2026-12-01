/**
 * A deck version records the title of the plan lesson it was made for (issue 535), and
 * `changedPlanLessonTitles`, which the lesson page asks, flags only the deck whose lesson was retitled.
 * The full path through plan import, deck upload, re-import and the lesson page's Share menu is
 * tests/e2e/deckPlanChanged.e2e.spec.ts.
 */
import { afterAll, beforeAll, expect, it } from 'vitest'

import { changedPlanLessonTitles } from '../../src/decks/planLessonTitle'
import { storeDeckSpec } from '../../src/decks/storage'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const spec = pilotDeckSpec()

const title = (text: string) => `${MARK}${text}`

let fx: RoleFixture
let planId: number
let v1Id: number
const deckIds: number[] = []
const versionIds: number[] = []

/** A plan version with one lesson per title. Lesson numbers follow the order given. */
async function planVersion(semver: string, lessonTitles: string[]): Promise<number> {
  const content = minimalBundleContent()
  const version = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      lessonPlan: planId,
      subjectGrade: fx.subjectGrade.id,
      semver,
      title: title(`Plan ${semver}`),
      ...content,
      // A fresh lesson each time: lessons sharing one `framework` or `resourceLinks` array would share
      // the row ids Payload assigns, and the second lesson's rows would collide on insert.
      lessons: lessonTitles.map((text) => ({
        ...minimalBundleContent().lessons[0],
        title: title(text),
      })),
    } as never,
    overrideAccess: true,
  })
  return version.id
}

const recordedTitle = async (versionId: number) => {
  const version = await fx.payload.findByID({
    collection: 'deck-versions',
    id: versionId,
    depth: 0,
    overrideAccess: true,
  })
  return version.planLessonTitle
}

/** The decks a lesson page would read for this plan, as its query selects them. */
const pageDecks = async () => {
  const { docs } = await fx.payload.find({
    collection: 'decks',
    where: { lessonPlan: { equals: planId } },
    sort: 'lessonNumber',
    depth: 0,
    pagination: false,
    overrideAccess: true,
    select: { lessonNumber: true, officialVersion: true },
  })
  return docs
}

const lessonsOf = async (versionId: number) => {
  const version = await fx.payload.findByID({
    collection: 'lesson-bundle-versions',
    id: versionId,
    depth: 0,
    overrideAccess: true,
  })
  return version.lessons ?? []
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: title('Deck plan'), subjectGrade: fx.subjectGrade.id },
    overrideAccess: true,
  })
  planId = plan.id
  v1Id = await planVersion('1.0.0', ['One', 'Two', 'Three'])
  await fx.payload.update({
    collection: 'lesson-plans',
    id: planId,
    data: { officialVersion: v1Id },
    overrideAccess: true,
  })
  for (const lessonNumber of [1, 2, 3]) {
    const deck = await fx.payload.create({
      collection: 'decks',
      data: {
        lessonPlan: planId,
        subjectGrade: fx.subjectGrade.id,
        substrandId: '99.1',
        lessonNumber,
        title: title(`Deck ${lessonNumber}`),
        importFingerprint: title(`fingerprint ${lessonNumber}`),
      },
      overrideAccess: true,
    })
    const version = await fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.0',
        spec: storeDeckSpec(spec),
      } as never,
      overrideAccess: true,
    })
    await fx.payload.update({
      collection: 'decks',
      id: deck.id,
      data: { officialVersion: version.id },
      overrideAccess: true,
    })
    deckIds.push(deck.id)
    versionIds.push(version.id)
  }
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

it('records the title of the lesson each deck was made for', async () => {
  expect(await Promise.all(versionIds.map(recordedTitle))).toEqual([
    title('One'),
    title('Two'),
    title('Three'),
  ])
})

it('flags no deck while the plan still has the same lesson titles', async () => {
  const changed = await changedPlanLessonTitles(
    fx.payload,
    await pageDecks(),
    await lessonsOf(v1Id),
  )
  expect(changed.size).toBe(0)
})

it('flags only the deck for the lesson a re-import retitled', async () => {
  const v2Id = await planVersion('1.1.0', ['One', 'Two, reworded', 'Three'])
  await fx.payload.update({
    collection: 'lesson-plans',
    id: planId,
    data: { officialVersion: v2Id },
    overrideAccess: true,
  })

  const changed = await changedPlanLessonTitles(
    fx.payload,
    await pageDecks(),
    await lessonsOf(v2Id),
  )
  expect([...changed]).toEqual([[deckIds[1], title('Two')]])
  // The deck keeps the title it was made for. The re-import does not rewrite it.
  expect(await recordedTitle(versionIds[1])).toBe(title('Two'))
})
