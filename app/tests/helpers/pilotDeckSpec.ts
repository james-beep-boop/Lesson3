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
