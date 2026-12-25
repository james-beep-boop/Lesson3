import JSZip from 'jszip'
import { expect, it } from 'vitest'

import { buildDeck } from '../../src/decks'
import { pilotV2, pilotV2Plan, stubArt } from '../helpers/pilotV2Fixture'

/** The colours of the four boxes in pilot Lesson 9's flow diagram, when it is drawn in colour. */
const boxColours = ['1F77B4', 'D62728', '2CA02C', 'FF7F0E']

// The builder runs in its own process (issue 1265), so this reads the diagram's slide in the file.
it.each([
  ['Mathematics', true],
  ['Essential Mathematics', true],
  ['Core Mathematics', true],
  ['Biology', false],
  ['General Science', false],
])('prints diagrams of a %s deck in black and white: %s', async (subject, blackAndWhite) => {
  const { spec } = pilotV2[9]
  const plan = pilotV2Plan()
  const deck = await JSZip.loadAsync(
    await buildDeck(spec, { ...plan, META: { ...plan.META, subject } }, 9, await stubArt(spec)),
  )
  const slides = await Promise.all(
    deck.file(/^ppt\/slides\/slide\d+\.xml$/).map((file) => file.async('string')),
  )
  const diagram = slides.filter((xml) => xml.includes('Mineral ions in soil water'))
  expect(diagram).toHaveLength(1)
  const used = boxColours.filter((colour) => diagram[0]!.includes(`srgbClr val="${colour}"`))
  expect(used).toEqual(blackAndWhite ? [] : boxColours)
})
