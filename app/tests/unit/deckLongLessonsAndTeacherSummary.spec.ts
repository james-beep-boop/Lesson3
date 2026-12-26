/**
 * Mark's deck builder @ 93656718 (issue 870): the two 120-minute Specimen Collection lessons, and
 * the optional `summary.teacher_only` that hides an assessment lesson's Summary Table slide.
 */
import { createHash } from 'node:crypto'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'

import { buildDeck, buildDeckWithReport } from '../../src/decks'
import { deckFieldAccess } from '../../src/decks/fieldShape'
import { deckSpecErrors } from '../../src/decks/spec'
import { deckFieldSplit, readDeckSpec, storeDeckSpec } from '../../src/decks/storage'
import { pilotV2, pilotV2Plan, stubArt } from '../helpers/pilotV2Fixture'

type Doc = Record<string, unknown>
type Spec = Doc & {
  lessonId: string
  summary: Doc & { minutes: number; teacher_only?: unknown }
  glance: Doc & { rows: { minutes: number }[] }
}
const lesson1 = () => structuredClone(pilotV2[1].spec) as unknown as Spec
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** Each slide's XML, in deck order. */
async function slideXml(pptx: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(pptx)
  const files = zip.file(/^ppt\/slides\/slide\d+\.xml$/)
  files.sort(
    (a, b) => Number(/(\d+)\.xml$/.exec(a.name)![1]) - Number(/(\d+)\.xml$/.exec(b.name)![1]),
  )
  return Promise.all(files.map((file) => file.async('string')))
}

async function summarySlide(pptx: Buffer): Promise<string> {
  const slides = (await slideXml(pptx)).filter((xml) => xml.includes('Summary Table: Lesson 1'))
  expect(slides).toHaveLength(1)
  return slides[0]!
}

describe('120-minute lessons', () => {
  /** Lesson 1 of the pilot, given this lesson ID and duration, with a spec timed for 120 minutes. */
  async function build120(lessonId: string, duration: string) {
    const plan = pilotV2Plan()
    Object.assign(plan.LESSONS[0]!, { lessonId, duration })
    const spec = lesson1()
    spec.lessonId = lessonId
    // The pilot spec is timed for 40 minutes; give the extra 80 to the summary and its glance row.
    spec.summary.minutes += 80
    spec.glance.rows.at(-1)!.minutes += 80
    return buildDeckWithReport(spec, plan, 1, await stubArt(spec))
  }

  const durations = [
    '3 x 40 minutes (120 minutes: a double and a single period)',
    '3 × 40 minutes (120 minutes)',
  ]

  for (const lessonId of ['ARES-L-M0PYXAVZ', 'ARES-L-1GR929NQ']) {
    it.each(durations)(
      `builds ${lessonId} with duration "%s"`,
      async (duration) => {
        const { pptx, report } = await build120(lessonId, duration)
        expect(report.errors).toEqual([])
        expect(pptx).not.toBeNull()
      },
      30_000,
    )
  }

  // Any other lesson reads "3 x 40 minutes" as a 40-minute lesson, so its 120 minutes do not fit.
  it.each(durations)(
    'still refuses any other lesson with duration "%s"',
    async (duration) => {
      const { report } = await build120(pilotV2[1].ids.lessonId, duration)
      expect(report.errors).toEqual([
        'slide minutes add up to 120, lesson is 40 minutes',
        'glance rows add up to 120, lesson is 40 minutes',
      ])
    },
    30_000,
  )

  it('keeps the listed lessons to their duration when it is not the 120-minute form', async () => {
    const { report } = await build120('ARES-L-M0PYXAVZ', '80 minutes')
    expect(report.errors).toEqual([
      'slide minutes add up to 120, lesson is 80 minutes',
      'glance rows add up to 120, lesson is 80 minutes',
    ])
  }, 30_000)
})

describe('a teacher-only summary', () => {
  const teacherOnly = () => {
    const spec = lesson1()
    spec.summary.teacher_only = true
    return spec
  }

  it('passes the upload check only as a boolean', () => {
    expect(deckSpecErrors(teacherOnly())).toEqual([])
    expect(
      deckSpecErrors({ ...lesson1(), summary: { ...lesson1().summary, teacher_only: false } }),
    ).toEqual([])
    for (const value of ['yes', 1, null, ['true']]) {
      const spec = lesson1()
      spec.summary.teacher_only = value
      expect(deckSpecErrors(spec), String(value)).toHaveLength(1)
      expect(deckSpecErrors(spec)[0]).toMatch(/^summary\.teacher_only: expected boolean/)
    }
  })

  it('survives storage, and a spec without it reads back without it', () => {
    expect(readDeckSpec(storeDeckSpec(teacherOnly()))).toMatchObject({
      summary: { teacher_only: true },
    })
    expect((readDeckSpec(storeDeckSpec(lesson1())) as Spec).summary).not.toHaveProperty(
      'teacher_only',
    )
  })

  it('is fixed and not offered in the editor, and a save keeps it', () => {
    expect(deckFieldAccess('summary.teacher_only')).toBe('hidden')
    const source = { spec: storeDeckSpec(teacherOnly()) as Spec }
    for (const admin of [false, true]) {
      for (const edit of [
        // The editor leaves hidden fields out of what it sends.
        (spec: Spec) => delete spec.summary.teacher_only,
        // A hand-made request cannot turn it off either.
        (spec: Spec) => void (spec.summary.teacher_only = false),
      ]) {
        const candidate = structuredClone(source)
        candidate.spec.summary.observe_prompt = 'What did you notice?'
        edit(candidate.spec)
        const prepared = deckFieldSplit.prepare(candidate, source, true)
        const saved = deckFieldSplit.restrict(prepared, source, admin, (message) => {
          throw new Error(message)
        }) as { spec: Spec }
        const read = readDeckSpec(saved.spec) as Spec
        expect(read.summary.observe_prompt).toBe('What did you notice?')
        expect(read.summary.teacher_only).toBe(true)
      }
    }
  })

  it('hides the Summary Table slide, and leaves the deck as before without it', async () => {
    const plain = lesson1()
    const art = await stubArt(plain)
    const hidden = await buildDeck(teacherOnly(), pilotV2Plan(), 1, art)
    expect(sha256(await buildDeck(teacherOnly(), pilotV2Plan(), 1, art))).toBe(sha256(hidden))
    const shown = await buildDeck(plain, pilotV2Plan(), 1, art)
    expect(sha256(await buildDeck(plain, pilotV2Plan(), 1, art))).toBe(sha256(shown))
    // `false` is the same as leaving it out.
    const offSpec = { ...plain, summary: { ...plain.summary, teacher_only: false } }
    expect(sha256(await buildDeck(offSpec, pilotV2Plan(), 1, art))).toBe(sha256(shown))

    const before = await summarySlide(shown)
    expect(before).not.toMatch(/<p:sld [^>]*show="0"/)
    expect(before).toContain('Fill in the Lesson 1 row of your Summary Table.')
    expect(before).not.toContain('TEACHER ONLY')

    const after = await summarySlide(hidden)
    expect(after).toMatch(/<p:sld [^>]*show="0"/)
    // The builder writes pill text in capitals.
    expect(after).toContain('TEACHER ONLY · HIDDEN')
    expect(after).toContain('Use after collecting all independent work.')
    expect(after).not.toContain('Fill in the Lesson 1 row')
    // Credits move from the Summary Table to the preceding slide when the Summary is hidden.
    const attribution = 'name="File attribution"'
    expect(before).toContain(attribution)
    expect(after).not.toContain(attribution)
    const others = async (pptx: Buffer) =>
      (await slideXml(pptx)).filter((xml) => !xml.includes('Summary Table: Lesson 1'))
    const hiddenOthers = await others(hidden)
    const shownOthers = await others(shown)
    expect(hiddenOthers.slice(0, -1)).toEqual(shownOthers.slice(0, -1))
    expect(hiddenOthers.at(-1)).toContain(attribution)
    expect(shownOthers.at(-1)).not.toContain(attribution)
    expect(
      hiddenOthers
        .at(-1)!
        .replace(/<p:sp>(?:(?!<\/p:sp>)[\s\S])*<\/p:sp>/g, (shape) =>
          shape.includes(attribution) ? '' : shape,
        ),
    ).toEqual(shownOthers.at(-1))
  }, 60_000)
})
