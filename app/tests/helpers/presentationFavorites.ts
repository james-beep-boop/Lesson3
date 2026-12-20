import { storeDeckSpec } from '../../src/decks/storage'
import type { DeckVersion } from '../../src/payload-types'
import { MARK, type RoleFixture } from './fixtures'
import { pilotDeckSpec } from './pilotDeckSpec'

export async function setupPresentationVersions(fx: RoleFixture, lessonNumber = 1) {
  const { payload, plan, subjectGrade, users } = fx
  const deck = await payload.create({
    collection: 'decks',
    depth: 0,
    data: {
      title: `${MARK}Presentation ${lessonNumber}`,
      lessonPlan: plan.id,
      subjectGrade: subjectGrade.id,
      substrandId: fx.version.meta!.substrand_id!,
      lessonNumber,
      importFingerprint: `favorites-${lessonNumber}`,
    },
  })
  const makeVersion = (semver: string) =>
    payload.create({
      collection: 'deck-versions',
      depth: 0,
      data: {
        deck: deck.id,
        subjectGrade: subjectGrade.id,
        semver,
        author: users.editor.id,
        spec: storeDeckSpec(pilotDeckSpec()) as DeckVersion['spec'],
      },
    })
  const first = await makeVersion('1.0.1')
  const second = await makeVersion('1.0.2')
  const setOfficial = (id: number) =>
    payload.update({ collection: 'decks', id: deck.id, data: { officialVersion: id } })
  await setOfficial(first.id)
  const favorites = async () =>
    (
      await payload.find({
        collection: 'favorites',
        where: { deck: { equals: deck.id } },
        depth: 0,
        pagination: false,
      })
    ).docs
  return { deck, first, second, setOfficial, favorites }
}
