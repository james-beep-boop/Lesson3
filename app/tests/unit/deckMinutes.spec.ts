/**
 * The editor's running total and its reasons not to save (issue 1422), against the real builder and the
 * server's field check, so what the editor says before a save is what the server says after it.
 */
import { APIError } from 'payload'
import { describe, expect, it, vi } from 'vitest'

// The database reads are faked; the builds and both checks are real.
const inputs = vi.hoisted(() => vi.fn())
vi.mock('../../src/endpoints/downloadDeck', () => ({ readDeckBuildInputs: inputs }))
vi.mock('../../src/decks/art', () => ({ findDeckArt: async () => null, readDeckArt: vi.fn() }))

import { checkMinutes, slidesTotal } from '../../src/components/DeckEditor/minutes'
import { storedFormState } from '../../src/components/DeckEditor/storedFormState'
import { buildDeckWithReport, lessonMinutes } from '../../src/decks'
import { builderNotes } from '../../src/decks/buildMessages'
import { storeDeckSpec } from '../../src/decks/storage'
import { deckLessonMinutesEndpoint, deckSaveFitRefusal } from '../../src/endpoints/deckSlidePreview'
import { rawToBundle } from '../../src/ingest/toBundle'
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
      const lesson = await lessonMinutes(plan, 1)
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
  ])('is the builder’s for %s, "%s"', async (lessonId, duration, minutes) => {
    const plan = pilotV2Plan()
    Object.assign(plan.LESSONS[0]!, { lessonId, duration })
    expect(await lessonMinutes(plan, 1)).toBe(minutes)
  })
})

describe('the total the editor refuses is the total the save refuses', () => {
  type Plan = ReturnType<typeof pilotV2Plan>
  const length = 40
  let ids = 0
  /** The editor's answer and the server's for one more minute on a slide of a saved version. */
  async function decisions(
    change: { plan?: (plan: Plan) => void; spec?: (spec: Spec) => void },
    { edit = (spec: Spec) => void (spec.slides[0]!.minutes += 1), official = true } = {},
  ) {
    const plan = pilotV2Plan()
    change.plan?.(plan)
    const before = edited(change.spec ?? (() => {}))
    const after = structuredClone(before)
    edit(after)
    // A version of its own for each case, as the endpoint keeps its answer for a version.
    const id = ++ids
    const source = { id, deck: 4, subjectGrade: 9, spec: stored(before) }
    inputs.mockImplementation(async () => {
      if (!official)
        throw new APIError('This lesson is missing from that lesson plan version.', 404)
      return {
        version: { id },
        deck: { lessonNumber: 1 },
        planId: 5,
        planVersion: { id: 6, ...rawToBundle(plan) },
      }
    })
    const req = {
      user: {
        id: 3,
        collection: 'users',
        assignments: [{ role: 'subjectAdmin', subjectGrade: 9 }],
      },
      routeParams: { id: String(id) },
      query: {},
      context: {},
      payload: { findByID: async () => source, logger: { warn: () => {}, error: () => {} } },
    } as never
    const response = (await deckLessonMinutesEndpoint.handler(req)) as Response
    const { minutes } = (await response.json()) as { minutes: number | null }
    const saved = await deckSaveFitRefusal(req, source, { spec: stored(after) })
    return {
      minutes,
      editor: checkMinutes(form(after), stored(before), minutes).refusal,
      server: saved.find((line) => line.startsWith("The slides' minutes add up to")) ?? null,
    }
  }

  it.each<[string, Parameters<typeof decisions>[0]]>([
    [
      'the plan has no ARES IDs',
      { plan: (plan) => void delete (plan.META as object as { unitId?: string }).unitId },
    ],
    ['the lesson has no ID', { plan: (plan) => void (plan.LESSONS[0]!.lessonId = '') }],
    ['an ID is not in the right form', { plan: (plan) => void (plan.META.unitId = 'ARES-U-1') }],
    [
      'the presentation was made for another lesson',
      { plan: (plan) => void (plan.LESSONS[0]!.lessonId = 'ARES-L-0000000Z') },
    ],
    [
      'the builder cannot read the lesson’s length',
      { plan: (plan) => void (plan.LESSONS[0]!.duration = '40 min') },
    ],
    [
      'the builder stops on something else in the presentation',
      { spec: (spec) => void (spec.slides[0]!.phase = 'nonsense') },
    ],
  ])(
    'neither refuses a wrong total when %s',
    async (_why, change) => {
      expect(await decisions(change)).toEqual({ minutes: null, editor: null, server: null })
    },
    60_000,
  )

  it('neither refuses it when the Official lesson plan has no such lesson', async () => {
    expect(await decisions({}, { official: false })).toEqual({
      minutes: null,
      editor: null,
      server: null,
    })
  })

  it('neither refuses it when the saved total was already wrong', async () => {
    const spec = (s: Spec) => void (s.slides[1]!.minutes += 3)
    expect(await decisions({ spec })).toEqual({ minutes: length, editor: null, server: null })
  }, 60_000)

  it('both refuse it otherwise, in the same words', async () => {
    const message =
      "The slides' minutes add up to 41, but the lesson is 40 minutes. Make them match."
    expect(await decisions({})).toEqual({ minutes: length, editor: message, server: message })
  }, 60_000)
})

describe('why minutes cannot be saved', () => {
  const total = slidesTotal(form(pilot()))
  const refusal = (after: Spec, before = pilot(), lesson: number | null | undefined = total) =>
    checkMinutes(form(after), stored(before), lesson).refusal

  it.each([-2, 2.5, null])('names the first invalid slide, with %s in it', (value) => {
    const spec = edited((s) => {
      s.slides[2]!.minutes = value as number
      s.slides[1]!.minutes = value as number
    })
    const message = 'Slide 2: Minutes must be a whole number, 0 or more.'
    expect(refusal(spec)).toBe(message)
    // Also while the lesson's length is not known, and when a save would not check the total.
    for (const lesson of [undefined, null]) {
      expect(checkMinutes(form(spec), stored(pilot()), lesson).refusal).toBe(message)
    }
  })

  it('holds a changed total, and no other edit, while the lesson’s length is not known', () => {
    const check = (edit: (spec: Spec) => void) =>
      checkMinutes(form(edited(edit)), stored(pilot()), undefined)
    expect(check((s) => void (s.slides[0]!.minutes += 1))).toEqual({
      total: null,
      refusal: "The minutes changed. Checking them against the lesson's length. Please wait.",
    })
    expect(check((s) => void (s.slides[0]!.title = 'New words')).refusal).toBeNull()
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
