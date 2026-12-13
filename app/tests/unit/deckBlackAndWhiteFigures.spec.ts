import { createRequire } from 'node:module'

import { afterEach, expect, it, vi } from 'vitest'

import { buildDeck } from '../../src/decks'
import manifest from '../../src/decks/vendor/fixtures/L1.manifest.json'
import rawBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

// The builder's figure module is shared by every build in this process, so spy on its switch.
const figures = createRequire(
  new URL('../../src/decks/vendor/generators/presentations/build_deck.js', import.meta.url),
)('./lib/figures.js') as { setBW: (on: boolean) => void }
const setBW = vi.spyOn(figures, 'setBW')

const bundle = withAresIds(rawBundle)

afterEach(() => {
  vi.unstubAllEnvs()
  setBW.mockClear()
})

it.each([
  ['Mathematics', true],
  ['Essential Mathematics', true],
  ['Core Mathematics', true],
  ['Biology', false],
  ['General Science', false],
])('prints diagrams of a %s deck in black and white: %s', async (subject, blackAndWhite) => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  await buildDeck(
    pilotDeckSpec(),
    { ...bundle, META: { ...bundle.META, subject } },
    manifest.lesson,
  )
  expect(setBW).toHaveBeenCalledTimes(1)
  expect(setBW).toHaveBeenCalledWith(blackAndWhite)
})
