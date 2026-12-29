/**
 * The editor's running total and its reasons not to save (issue 1422), against the real builder and the
 * server's field check, so what the editor says before a save is what the server says after it.
 */
import { describe, expect, it } from 'vitest'

import { checkMinutes, slidesTotal } from '../../src/components/DeckEditor/minutes'
import { storedFormState } from '../../src/components/DeckEditor/storedFormState'
import { buildDeckWithReport, lessonMinutes } from '../../src/decks'
import { builderNotes } from '../../src/decks/buildMessages'
import { storeDeckSpec } from '../../src/decks/storage'
import { pilotV2, pilotV2Plan, stubArt } from '../helpers/pilotV2Fixture'

const pilot = () => structuredClone(pilotV2[1].spec)
type Spec = ReturnType<typeof pilot>
const stored = (spec: Spec) => storeDeckSpec(spec) as Record<string, unknown>
const form = (spec: Spec) => storedFormState(stored(spec))
const edited = (edit: (spec: Spec) => void) => {
  const spec = pilot()
  edit(spec)
  return spec
}

describe('the running total', () => {
  it.each<[string, (spec: Spec) => void]>([
    ['nothing', () => {}],
    ['a slide', (spec) => void (spec.slides[1]!.minutes += 1)],
    ['the last slide', (spec) => void (spec.slides.at(-1)!.minutes += 2)],
    ['the unit map', (spec) => void (spec.unit_map_minutes += 3)],
    ['the goals', (spec) => void (spec.goals_minutes += 4)],
    ['the summary', (spec) => void (spec.summary.minutes += 5)],
    [
      'a Safety slide',
      (spec) => {
        spec.safety.rules = ['Wash your hands.'] as never
        spec.safety.minutes = 6
      },
    ],
    [
      'the minutes of a Safety slide that is not there',
      (spec) => {
        spec.safety.rules = []
        spec.safety.minutes = 7
      },
    ],
  ])(
    'adds up and says what the builder does after a change to %s',
    async (_name, edit) => {
      const spec = edited(edit)
      const plan = pilotV2Plan()
      const { report } = await buildDeckWithReport(spec, plan, 1, await stubArt(spec))
      expect(report.slides, report.errors.join()).not.toEqual([])
      const said = report.errors.findIndex((error) => error.startsWith('slide minutes add up to'))
      const lesson = (await lessonMinutes(plan, 1))!
      const { total } = checkMinutes(form(spec), stored(spec), lesson)
      expect(total!.message).toBe(said < 0 ? null : builderNotes(report, spec).errors[said]!.text)
      const sum = said < 0 ? lesson : Number(/up to (\d+)/.exec(report.errors[said]!)![1])
      expect(total!.text).toBe(`Slides: ${sum} of ${lesson} minutes`)
    },
    30_000,
  )
})

describe('the lesson’s length', () => {
  it.each([
    ['ARES-L-00000001', '80 minutes', 80],
    ['ARES-L-00000001', '40 minutes (plus homework)', 40],
    ['ARES-L-M0PYXAVZ', '3 x 40 minutes (120 minutes)', 120],
    ['ARES-L-00000001', '55 minutes', null],
    ['ARES-L-00000001', '40 min', null],
  ])('is the builder’s for %s, "%s"', async (lessonId, duration, minutes) => {
    const plan = pilotV2Plan()
    Object.assign(plan.LESSONS[0]!, { lessonId, duration })
    expect(await lessonMinutes(plan, 1)).toBe(minutes)
  })
})

describe('why minutes cannot be saved', () => {
  const total = slidesTotal(form(pilot()))
  const refusal = (after: Spec, before = pilot(), lesson: number | null = total) =>
    checkMinutes(form(after), stored(before), lesson).refusal

  it.each([-2, 2.5, null])('names the first invalid slide, with %s in it', (value) => {
    const spec = edited((s) => {
      s.slides[2]!.minutes = value as number
      s.slides[1]!.minutes = value as number
    })
    const message = 'Slide 2: Minutes must be a whole number, 0 or more.'
    expect(refusal(spec)).toBe(message)
    // Also while the lesson's length is not known.
    expect(refusal(spec, pilot(), null)).toBe(message)
  })

  it('names minutes that are not on a slide of the list', () => {
    expect(refusal(edited((s) => void (s.goals_minutes = 1.5)))).toBe(
      'Goals: Minutes must be a whole number, 0 or more.',
    )
  })

  it('gives the server’s message for a wrong total, until it is right again', () => {
    const wrong = edited((s) => void (s.slides[0]!.minutes += 1))
    expect(refusal(wrong)).toBe(
      `The slides' minutes add up to ${total + 1}, but the lesson is ${total} minutes. Make them match.`,
    )
    expect(
      refusal(
        edited((s) => {
          s.slides[0]!.minutes += 1
          s.slides[1]!.minutes -= 1
        }),
      ),
    ).toBeNull()
  })

  it('refuses nothing the saved version already had, as the server does', () => {
    const wrong = edited((s) => void (s.slides[0]!.minutes += 1))
    expect(checkMinutes(form(wrong), stored(wrong), total)).toEqual({
      total: { text: `Slides: ${total + 1} of ${total} minutes`, message: expect.any(String) },
      refusal: null,
    })
    const invalid = edited((s) => void (s.slides[0]!.minutes = 2.5))
    expect(refusal(invalid, invalid)).toBeNull()
  })
})
