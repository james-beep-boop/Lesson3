/**
 * Issue 1016: saving a lesson plan version asks the database, in one query, which presentations have
 * Aids in ANY of their versions (`presentationsWithAids`, `lib/derivedDocumentSave.ts`). That answer
 * is the `hasAids` signed into the save confirmation, so it must be exactly what the old read gave:
 * every version of every presentation read with its Aids, `aids.length > 0` on any of them.
 *
 * The fixture is the set of histories that tell "any version" apart from a narrower check: Aids only
 * in an old version, only in the newest, in none, and only in a version a later upload replaced.
 * A query that looked only at the newest (or the Official, or a non-replaced) version would drop the
 * first and last. Requires a DB.
 */
import { sql } from '@payloadcms/db-postgres'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { storeDeckAids, storeDeckSpec } from '../../src/decks/storage'
import { presentationsWithAids } from '../../src/lib/derivedDocumentSave'
import { relId } from '../../src/lib/relId'
import type { DeckVersion } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import { minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

let fx: RoleFixture
const ids: Record<'oldOnly' | 'newestOnly' | 'none' | 'replaced', number> = {
  oldOnly: 0,
  newestOnly: 0,
  none: 0,
  replaced: 0,
}

const spec = pilotDeckSpec()
const someAids = () =>
  storeDeckAids({
    aids: [
      {
        kind: 'reference_sheet',
        title: 'Cell parts reference sheet',
        slide: spec.slides[0]!.title,
        intro: '',
        sections: [{ text: 'Use the diagram to name the parts of a cell.' }],
      },
    ],
  }).aids as DeckVersion['aids']

/** A presentation with one version per entry, oldest first; `true` = that version has Aids. */
async function presentation(lessonNumber: number, history: { aids: boolean; round?: number }[]) {
  const deck = await fx.payload.create({
    collection: 'decks',
    depth: 0,
    data: {
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: minimalBundleContent().meta.substrand_id,
      lessonNumber,
      title: `Presentation ${lessonNumber}`,
      importFingerprint: `presentation-${lessonNumber}`,
    },
  })
  const versions: number[] = []
  for (const [index, { aids, round }] of history.entries()) {
    const version = await fx.payload.create({
      collection: 'deck-versions',
      depth: 0,
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver: `1.0.${index}`,
        round,
        spec: storeDeckSpec(spec) as DeckVersion['spec'],
        aids: aids ? someAids() : undefined,
      },
    })
    versions.push(version.id)
  }
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: versions.at(-1) },
  })
  return { deck: deck.id, versions }
}

/** The read this replaced, kept here as the reference answer. */
async function oldAnswer(deckIds: number[]) {
  const { docs } = await fx.payload.find({
    collection: 'deck-versions',
    where: { deck: { in: deckIds } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
    showHiddenFields: true,
    select: { deck: true, aids: { id: true } },
  })
  return new Set(docs.filter(({ aids }) => aids?.length).map(({ deck }) => relId(deck)))
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  ids.oldOnly = (await presentation(1, [{ aids: true }, { aids: false }, { aids: false }])).deck
  ids.newestOnly = (await presentation(2, [{ aids: false }, { aids: false }, { aids: true }])).deck
  ids.none = (await presentation(3, [{ aids: false }, { aids: false }])).deck
  const replaced = await presentation(4, [
    { aids: true, round: 1 },
    { aids: false, round: 2 },
  ])
  ids.replaced = replaced.deck
  // As `replaceSeries` stamps an upload's earlier round (lib/replaceSeries.ts), in SQL.
  await drizzleOf(fx.payload).execute(
    sql`UPDATE deck_versions SET replaced_at = now() WHERE id = ${replaced.versions[0]!}`,
  )
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

it('names each presentation with Aids in any version, exactly as the old read did', async () => {
  const deckIds = Object.values(ids)
  const answer = await presentationsWithAids({ payload: fx.payload }, deckIds)

  expect([...answer].sort((a, b) => a - b)).toEqual(
    [ids.oldOnly, ids.newestOnly, ids.replaced].sort((a, b) => a - b),
  )
  expect(answer).toEqual(await oldAnswer(deckIds))
})

it('answers only for the presentations asked about', async () => {
  expect(await presentationsWithAids({ payload: fx.payload }, [ids.oldOnly, ids.none])).toEqual(
    new Set([ids.oldOnly]),
  )
  expect(await presentationsWithAids({ payload: fx.payload }, [])).toEqual(new Set())
})
