import { JSDOM } from 'jsdom'
import JSZip from 'jszip'
import { afterEach, expect, it, vi } from 'vitest'

import { buildDeck } from '../../src/decks'
import rawBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import manifest from '../../src/decks/vendor/fixtures/L1.manifest.json'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

const spec = pilotDeckSpec()
const bundle = withAresIds(rawBundle)

afterEach(() => vi.unstubAllEnvs())

const quizUrl = (question: string) => `https://quiz.example/quiz/bio-g10-l01/3/question/${question}`
const targetPattern = /Target="([^"]*\/question\/[^"]*)"/g

function elements(root: Document, tag: string): Element[] {
  return Array.from(root.getElementsByTagName(tag))
}

/** The quiz icons on each slide that has any, in deck order. */
async function quizIcons(deck: JSZip) {
  const { window } = new JSDOM()
  const icons: { labels: string[]; alts: string[]; targets: string[] }[] = []
  try {
    const parser = new window.DOMParser()
    for (let n = 1; deck.file(`ppt/slides/slide${n}.xml`); n++) {
      const xml = await deck.file(`ppt/slides/slide${n}.xml`)!.async('string')
      const relsFile = deck.file(`ppt/slides/_rels/slide${n}.xml.rels`)
      const rels = relsFile ? await relsFile.async('string') : ''
      const slide = parser.parseFromString(xml, 'application/xml')
      const texts = elements(slide, 'a:t').map((node) => node.textContent ?? '')
      const descrs = elements(slide, 'p:cNvPr').map((node) => node.getAttribute('descr') ?? '')
      const labels = texts.filter((text) => text.startsWith('Check understanding'))
      const alts = descrs.filter((descr) => descr.includes('opens quiz question'))
      // The icon and its label each carry the link, so every URL has two relationships.
      const targets = [...new Set(Array.from(rels.matchAll(targetPattern), (match) => match[1]!))]
      if (labels.length) icons.push({ labels, alts, targets })
    }
  } finally {
    window.close()
  }
  return icons
}

it('numbers quiz icons in deck order when the ids are out of order across slides', async () => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  // The quiz file lists q02 before q01, so the first icon in the deck is question 1 by place.
  // Slides 0 and 2 are ordinary slides: since upstream cd13c577 a check-for-understanding slide uses a
  // fixed STOP layout that draws no quiz icons, and the pilot's slide 1 is one.
  const quizSpec = {
    ...spec,
    slides: [
      { ...spec.slides[0], quiz_links: [quizUrl('q02')] },
      spec.slides[1],
      { ...spec.slides[2], quiz_links: [quizUrl('q01')] },
      ...spec.slides.slice(3),
    ],
  }
  const deck = await JSZip.loadAsync(await buildDeck(quizSpec, bundle, manifest.lesson))

  expect(await quizIcons(deck)).toEqual([
    {
      labels: ['Check understanding (question 1)'],
      alts: ['Check understanding (question 1) - opens quiz question q02 in ARES'],
      targets: [quizUrl('q02')],
    },
    {
      labels: ['Check understanding (question 2)'],
      alts: ['Check understanding (question 2) - opens quiz question q01 in ARES'],
      targets: [quizUrl('q01')],
    },
  ])
}, 20_000)

it('shows the icons on one slide in question order', async () => {
  vi.stubEnv('DECK_ALLOW_MISSING_ART', '1')
  const quizSpec = {
    ...spec,
    slides: [
      { ...spec.slides[0], quiz_links: [quizUrl('q02'), quizUrl('q01')] },
      ...spec.slides.slice(1),
    ],
  }
  const deck = await JSZip.loadAsync(await buildDeck(quizSpec, bundle, manifest.lesson))

  expect(await quizIcons(deck)).toEqual([
    {
      labels: ['Check understanding (question 1)', 'Check understanding (question 2)'],
      alts: [
        'Check understanding (question 1) - opens quiz question q01 in ARES',
        'Check understanding (question 2) - opens quiz question q02 in ARES',
      ],
      targets: [quizUrl('q01'), quizUrl('q02')],
    },
  ])
}, 20_000)
