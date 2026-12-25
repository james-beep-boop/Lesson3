import { readFile } from 'node:fs/promises'
import JSZip from 'jszip'

import { deckArtIds } from '../../src/decks/spec'
import rawPilotSpec from '../../src/decks/vendor/fixtures/L1.spec.json'

const stopTopics = [
  'Amina’s cut',
  'cut healing',
  'predictions',
  'cell shapes',
  'the unit question',
  'notices and wonders',
  'the first cell model',
]

export function pilotDeckSpec() {
  const spec = structuredClone(rawPilotSpec)
  let stop = 0
  return {
    ...spec,
    glance: { ...spec.glance, big_ideas: ['Living things are made of cells.'] },
    slides: spec.slides.map((slide) =>
      slide.check_for_understanding ? { ...slide, cfu_about: stopTopics[stop++]! } : slide,
    ),
  }
}

/**
 * A deck upload ZIP holding each spec as `L<n>.spec.json` and a picture for every illustration it
 * names. The upstream illustrations are not in the fixture tree, and the production renderer fails
 * on missing art, so every test that downloads rendered slides from the app uploads them this way.
 * `pictures` replaces the picture of the art ids it names.
 */
export async function deckUploadZip(
  specs: Record<number, Record<string, unknown>>,
  pictures: Record<string, Buffer> = {},
  name = 'decks.zip',
): Promise<File> {
  const image = await readFile(
    new URL('../../src/decks/vendor/data/logos/Seavuria_Logo.png', import.meta.url),
  )
  const zip = new JSZip()
  for (const [lesson, spec] of Object.entries(specs)) {
    zip.file(`L${lesson}.spec.json`, JSON.stringify(spec))
    for (const id of deckArtIds(spec)) {
      if (id) zip.file(`art/final/${id}.png`, pictures[id] ?? image)
    }
  }
  return new File([await zip.generateAsync({ type: 'arraybuffer' })], name)
}
