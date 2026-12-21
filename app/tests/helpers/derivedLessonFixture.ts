import { readFile } from 'node:fs/promises'

import { storeDeckAids, storeDeckSpec } from '../../src/decks/storage'
import type { DeckVersion } from '../../src/payload-types'
import { MARK, minimalBundleContent, type RoleFixture } from './fixtures'
import { pilotDeckSpec } from './pilotDeckSpec'

export const FIRST_LESSON = 'Cells and membranes'
export const SECOND_LESSON = 'Tissues and organs'
export const FIRST_PRESENTATION = 'Slides about cells'
export const SECOND_PRESENTATION = 'Slides about tissues'
export const QUICK_CHECK = 'Cells quick check'

export async function derivedLessonFixture(fx: RoleFixture) {
  const content = minimalBundleContent()
  const source = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    depth: 0,
    data: {
      ...content,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      title: `${MARK}Derived lesson plan`,
      semver: '1.1.0',
      lessons: [
        { ...content.lessons[0], title: FIRST_LESSON },
        { ...minimalBundleContent().lessons[0], title: SECOND_LESSON },
      ],
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: source.id },
  })
  const makePresentation = async (lessonNumber: number, title: string, withAids = false) => {
    const deck = await fx.payload.create({
      collection: 'decks',
      depth: 0,
      data: {
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: content.meta.substrand_id,
        lessonNumber,
        title,
        importFingerprint: title,
      },
    })
    const spec = pilotDeckSpec()
    const version = await fx.payload.create({
      collection: 'deck-versions',
      depth: 0,
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '1.0.0',
        spec: storeDeckSpec(spec) as DeckVersion['spec'],
        aids: withAids
          ? (storeDeckAids({
              aids: [
                {
                  kind: 'reference_sheet',
                  title: 'Cell parts reference sheet',
                  slide: spec.slides[0]!.title,
                  intro: '',
                  sections: [{ text: 'Use the diagram to name the parts of a cell.' }],
                },
              ],
            }).aids as DeckVersion['aids'])
          : undefined,
      },
    })
    await fx.payload.update({
      collection: 'decks',
      id: deck.id,
      data: { officialVersion: version.id },
    })
    return deck.id
  }

  const [deckId, secondDeckId] = [
    await makePresentation(1, FIRST_PRESENTATION, true),
    await makePresentation(2, SECOND_PRESENTATION),
  ]
  const pdf = await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))
  const file = await fx.payload.create({
    collection: 'supporting-files',
    context: { importingSupportingFiles: true },
    overrideAccess: true,
    depth: 0,
    data: {
      lessonPlan: fx.plan.id,
      lessonNumber: 1,
      title: QUICK_CHECK,
      kind: 'quick-check',
    },
    file: {
      name: 'quick-check.pdf',
      mimetype: 'application/pdf',
      data: pdf,
      size: pdf.length,
    },
  })
  return { source, deckId, secondDeckId, file }
}
