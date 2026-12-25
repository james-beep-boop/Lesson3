/**
 * P2's pilot presentations (issue 712): Mark's builder with two-part
 * check-for-understanding slides, ARES IDs and one fixed build date, run on his Biology SS2.1 pilot
 * specs.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import Ajv from 'ajv'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'

import {
  buildDeck,
  buildDeckWithChecks,
  buildDeckWithReport,
  DeckBuildError,
  NO_PLAN_IDS,
} from '../../src/decks'
import { deckAidsErrors } from '../../src/decks/aids'
import { readDeckUpload } from '../../src/decks/importFiles'
import { deckSpecErrors, deckSpecSchema } from '../../src/decks/spec'
import { deckBuildData } from '../../src/decks/renderVersion'
import { readDeckSpec, storeDeckSpec } from '../../src/decks/storage'
import { bundleToAresData } from '../../src/generator/adapter'
import { rawToBundle } from '../../src/ingest/toBundle'
import { canonicalJson } from '../../src/lib/canonicalJson'
import type { LessonBundleVersion } from '../../src/payload-types'
import {
  pilotV2,
  pilotV2Plan,
  pilotV2Release,
  randomIdSeed,
  stubArt,
} from '../helpers/pilotV2Fixture'

type Spec = Record<string, unknown> & { slides: Record<string, unknown>[] }
const specOf = (lesson: 1 | 9) => structuredClone(pilotV2[lesson].spec) as unknown as Spec
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const ledgerOnDisk = join(process.cwd(), 'src/decks/vendor/data/id_ledger.json')

async function slideTexts(pptx: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(pptx)
  const files = zip.file(/^ppt\/slides\/slide\d+\.xml$/)
  files.sort(
    (a, b) => Number(/(\d+)\.xml$/.exec(a.name)![1]) - Number(/(\d+)\.xml$/.exec(b.name)![1]),
  )
  const text = (xml: string) =>
    xml
      .replace(/&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
  return Promise.all(files.map(async (file) => text(await file.async('string'))))
}

describe('the pilot specs, aids and IDs files', () => {
  it('validate exactly as P2 wrote them, and survive storage', () => {
    const validate = new Ajv({ allErrors: true }).compile(deckSpecSchema)
    for (const lesson of [1, 9] as const) {
      const { spec, aids } = pilotV2[lesson]
      expect(deckSpecErrors(spec), `L${lesson} spec`).toEqual([])
      expect(validate(spec), JSON.stringify(validate.errors)).toBe(true)
      expect(deckAidsErrors(aids), `L${lesson} aids`).toEqual([])

      // Stored rows cannot tell an empty list from no list, so these read back absent. An empty
      // `cfu_expected` is kept: it turns the quiz links off.
      const expected = specOf(lesson)
      for (const key of ['cfu_held', 'figure_coverage']) {
        if (!(expected[key] as unknown[]).length) delete expected[key]
      }
      expect(canonicalJson(readDeckSpec(storeDeckSpec(spec)))).toBe(canonicalJson(expected))
    }
    const stops = pilotV2[9].spec.slides.filter((slide) => 'cfu' in slide)
    expect(stops.map((slide) => (slide as { cfu: { part: number } }).cfu.part)).toEqual([1, 2])
  })

  it('accepts an optional goals caption and preserves it through storage', () => {
    const spec = { ...specOf(1), goals_caption: 'Keep the equipment dry.' }
    expect(deckSpecErrors(spec)).toEqual([])
    expect(readDeckSpec(storeDeckSpec(spec))).toHaveProperty('goals_caption', spec.goals_caption)
  })

  it('still refuses unknown fields and invalid values anywhere in the spec', () => {
    const stop = () => specOf(9).slides.findIndex((slide) => 'cfu' in slide)
    const cases: [string, (spec: Spec) => void][] = [
      ['quiz_registry: unexpected key', (spec) => void (spec.quiz_registry = [])],
      ['slides[0].cfu_reason: unexpected key', (spec) => void (spec.slides[0]!.cfu_reason = '')],
      [
        `slides[${stop()}].cfu.reasons: unexpected key`,
        (spec) => void ((spec.slides[stop()]!.cfu as Record<string, unknown>).reasons = []),
      ],
      [
        `slides[${stop()}].cfu.options: give exactly 4 options`,
        (spec) => void (spec.slides[stop()]!.cfu as { options: string[] }).options.push('E'),
      ],
      [
        `slides[${stop()}].cfu.answer: use A, B, C or D`,
        (spec) => void ((spec.slides[stop()]!.cfu as Record<string, unknown>).answer = 'E'),
      ],
      [
        `slides[${stop()}].cfu.part: use 1 or 2`,
        (spec) => void ((spec.slides[stop()]!.cfu as Record<string, unknown>).part = 3),
      ],
      [
        `slides[${stop()}].notes.ordered[0]: give a label and a list of lines`,
        (spec) =>
          void ((spec.slides[stop()]!.notes as { ordered: unknown[] }).ordered[0] = ['DO', 'x']),
      ],
      ['exit_ticket: expected string, got number', (spec) => void (spec.exit_ticket = 4)],
      ['goals_caption: expected string, got number', (spec) => void (spec.goals_caption = 4)],
    ]
    for (const [message, change] of cases) {
      const spec = specOf(9)
      change(spec)
      expect(deckSpecErrors(spec)).toEqual([message])
    }
    expect(deckAidsErrors({ ...pilotV2[1].aids, aid_count: 4 })).toEqual([
      'aid_count: unexpected key',
    ])
  })

  it('refuses at upload a spec whose lesson ID disagrees with its IDs file', async () => {
    const file = (name: string, data: unknown) => new File([JSON.stringify(data)], name)
    const { spec, ids } = pilotV2[9]
    const read = await readDeckUpload([file('L09.spec.json', spec), file('L09.ids.json', ids)])
    expect(read.specs.map(({ lessonNumber, raw }) => [lessonNumber, raw.lessonId])).toEqual([
      [9, ids.lessonId],
    ])
    await expect(
      readDeckUpload([
        file('L09.spec.json', spec),
        file('L09.ids.json', { ...ids, lessonId: pilotV2[1].ids.lessonId }),
      ]),
    ).rejects.toThrow('L09.ids.json: The presentation IDs disagree with its matching IDs file.')
  })
})

describe('building the pilot presentations', () => {
  it.each([false, true])(
    'counts check positions in the built slides (safety: %s)',
    async (safety) => {
      const base = pilotV2[9].spec
      const spec = safety
        ? {
            ...base,
            goals_minutes: base.goals_minutes - 1,
            safety: {
              ...base.safety,
              title: 'Safety first',
              rules: ['Keep the bench clear.'],
              minutes: 1,
            },
            summary: { ...base.summary, teacher_only: true },
          }
        : base
      const { pptx, checks } = await buildDeckWithChecks(
        spec,
        pilotV2Plan(),
        9,
        await stubArt(spec),
      )
      const zip = await JSZip.loadAsync(pptx)
      const presentation = await zip.file('ppt/presentation.xml')!.async('string')
      const relationships = await zip.file('ppt/_rels/presentation.xml.rels')!.async('string')
      const targets = new Map(
        [...relationships.matchAll(/Id="([^"]+)"[^>]*Target="(slides\/slide\d+\.xml)"/g)].map(
          ([, id, target]) => [id, target],
        ),
      )
      const slides = await Promise.all(
        [...presentation.matchAll(/<p:sldId [^>]*r:id="([^"]+)"/g)].map(([, id]) =>
          zip.file(`ppt/${targets.get(id)}`)!.async('string'),
        ),
      )
      let pdfPage = 0
      const counted = slides.flatMap((xml, index) => {
        if (/<p:sld [^>]*show="0"/.test(xml)) return []
        pdfPage++
        return /PART [12] OF 2/.test(xml) ? [{ cfuId: 'C1', slide: index + 1, pdfPage }] : []
      })
      expect(slides.length - pdfPage).toBe(safety ? 4 : 3)
      expect(counted).toHaveLength(2)
      expect(checks).toEqual(counted)
    },
  )

  it('builds Lessons 1 and 9 with the CFU slides, the fixed date and the IDs, without a ledger file', async () => {
    expect(existsSync(ledgerOnDisk)).toBe(false)
    for (const lesson of [1, 9] as const) {
      const { spec, ids } = pilotV2[lesson]
      const art = await stubArt(spec)
      const pptx = await buildDeck(spec, pilotV2Plan(), lesson, art)
      expect(sha256(await buildDeck(spec, pilotV2Plan(), lesson, art))).toBe(sha256(pptx))

      const zip = await JSZip.loadAsync(pptx)
      const core = await zip.file('docProps/core.xml')!.async('string')
      expect(core.match(/<dcterms:(?:created|modified)[^>]*>[^<]*</g)).toEqual([
        '<dcterms:created xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z<',
        '<dcterms:modified xsi:type="dcterms:W3CDTF">2026-01-01T00:00:00Z<',
      ])
      expect(core).toContain(`<cp:keywords>${ids.unitId} ${ids.lessonId}</cp:keywords>`)
      expect(new Set(Object.values(zip.files).map(({ date }) => date.toISOString()))).toEqual(
        new Set(['2026-01-01T00:00:00.000Z']),
      )

      const texts = await slideTexts(pptx)
      const part = (n: number) => texts.filter((xml) => xml.includes(`PART ${n} OF 2`))
      if (lesson === 1) {
        expect(part(1)).toHaveLength(0)
        expect(part(2)).toHaveLength(0)
        continue
      }
      // Part 1 (the question and its four options) is followed straight away by part 2 (reasons).
      const stop = spec.slides.find((slide) => 'cfu' in slide) as unknown as {
        cfu: Record<string, string[]>
      }
      expect(part(1)).toHaveLength(1)
      expect(part(2)).toHaveLength(1)
      expect(texts.indexOf(part(2)[0]!)).toBe(texts.indexOf(part(1)[0]!) + 1)
      for (const option of stop.cfu.options!) {
        expect(part(1)[0]).toContain(option)
      }
    }
    expect(existsSync(ledgerOnDisk)).toBe(false)
  }, 60_000)

  it('keeps an empty cfu_expected through storage, so the quiz links stay off', async () => {
    const spec = specOf(1)
    expect(spec.cfu_expected).toEqual([])
    const slide = spec.slides.findIndex(({ phase }) => phase === 'observe')
    spec.slides[slide]!.quiz_links = ['https://example.org/quiz']
    const { cfu_expected: _listed, ...unlisted } = spec
    const art = await stubArt(spec)
    const build = async (deckSpec: object) =>
      sha256(await buildDeck(deckSpec, pilotV2Plan(), 1, art))

    const stored = readDeckSpec(storeDeckSpec(spec)) as Spec
    expect(stored.cfu_expected).toEqual([])
    expect(readDeckSpec(storeDeckSpec(unlisted))).not.toHaveProperty('cfu_expected')
    expect(await build(stored)).toBe(await build(spec))
    // Without the list the builder draws the quiz link, so the stored spec must keep it.
    expect(await build(unlisted)).not.toBe(await build(spec))
  }, 60_000)

  it('builds from a stored plan version, putting back the IDs its Word data leaves out', async () => {
    const version = rawToBundle(pilotV2Plan()) as unknown as LessonBundleVersion
    // The Word documents' data has no IDs, so a download would refuse every deck without them.
    expect(bundleToAresData(version).META).not.toHaveProperty('unitId')
    for (const lesson of [1, 9] as const) {
      const { spec, ids } = pilotV2[lesson]
      const pptx = await buildDeck(spec, deckBuildData(version), lesson, await stubArt(spec))
      const core = await (await JSZip.loadAsync(pptx)).file('docProps/core.xml')!.async('string')
      expect(core).toContain(`<cp:keywords>${ids.unitId} ${ids.lessonId}</cp:keywords>`)
    }

    const withoutIds = structuredClone(version) as unknown as {
      meta: Record<string, unknown>
      lessons: Record<string, unknown>[]
    }
    delete withoutIds.meta.unitId
    for (const row of withoutIds.lessons) delete row.lessonId
    const data = deckBuildData(withoutIds as unknown as LessonBundleVersion)
    const { report } = await buildDeckWithReport(pilotV2[9].spec, data, 9)
    expect(report.errors).toEqual([NO_PLAN_IDS])
  }, 60_000)

  it('builds different lessons at the same time', async () => {
    const decks = await Promise.all(
      ([1, 9, 1, 9] as const).map(async (lesson) => {
        const { spec } = pilotV2[lesson]
        return buildDeck(spec, pilotV2Plan(), lesson, await stubArt(spec))
      }),
    )
    const keywords = await Promise.all(
      decks.map(
        async (pptx) =>
          /<cp:keywords>([^<]*)</.exec(
            await (await JSZip.loadAsync(pptx)).file('docProps/core.xml')!.async('string'),
          )?.[1],
      ),
    )
    const { 1: first, 9: ninth } = pilotV2
    expect(keywords).toEqual(
      [first, ninth, first, ninth].map(({ ids }) => `${ids.unitId} ${ids.lessonId}`),
    )
  }, 60_000)

  it('keeps each build to its own unit when two units build at the same time', async () => {
    // Each deck carries its own plan's IDs, not another build's.
    const releases = [pilotV2Release(), pilotV2Release(), pilotV2Release()]
    const keywords = await Promise.all(
      releases.map(async (release) => {
        const { spec } = release[9]
        const pptx = await buildDeck(spec, release.plan, 9, await stubArt(spec))
        const core = await (await JSZip.loadAsync(pptx)).file('docProps/core.xml')!.async('string')
        return /<cp:keywords>([^<]*)</.exec(core)?.[1]
      }),
    )
    expect(keywords).toEqual(
      releases.map(({ plan }) => `${plan.META.unitId} ${plan.LESSONS[8]!.lessonId}`),
    )
    expect(releases.map((release) => release[9].spec.lessonId)).toEqual(
      releases.map(({ plan }) => plan.LESSONS[8]!.lessonId),
    )
  }, 60_000)

  it('says in plain words that a plan without ARES IDs cannot build its presentation', async () => {
    const { spec } = pilotV2[9]
    const plan = pilotV2Plan()
    const withoutIds = {
      ...plan,
      META: { ...plan.META, unitId: undefined },
      LESSONS: plan.LESSONS.map(({ lessonId: _lessonId, ...lesson }) => lesson),
    }
    for (const data of [withoutIds, { ...plan, META: { ...plan.META, unitId: '' } }]) {
      const { pptx, report } = await buildDeckWithReport(spec, data, 9)
      expect(pptx).toBeNull()
      expect(report.errors).toEqual([NO_PLAN_IDS])
      const refusal = await buildDeck(spec, data, 9).catch((error: unknown) => error)
      expect(refusal).toBeInstanceOf(DeckBuildError)
      expect((refusal as DeckBuildError).lines).toEqual([NO_PLAN_IDS])
    }
  })

  it("skips only the builder's ID ledger lookup, whatever ARES_ID_LEDGER said before", async () => {
    // Lesson3 ships no ledger (issue 749). A path left in the environment would make the builder
    // look for that file and refuse every deck.
    process.env.ARES_ID_LEDGER = join(process.cwd(), 'no-such-dir/id_ledger.json')
    const { spec } = pilotV2[9]
    const { report } = await buildDeckWithReport(spec, pilotV2Plan(), 9, await stubArt(spec))
    expect(report.errors).toEqual([])
    expect(process.env.ARES_ID_LEDGER).toBe('none')
    expect(existsSync(ledgerOnDisk)).toBe(false)
  }, 30_000)

  it("still checks the form of the plan's IDs and that the spec was made for its unit", async () => {
    const { spec } = pilotV2[9]
    const art = await stubArt(spec)
    const refusal = (data: ReturnType<typeof pilotV2Plan>, deckSpec: object = spec) =>
      buildDeck(deckSpec, data, 9, art)
        .then(() => null)
        .catch((error: DeckBuildError) => error.lines)
    const badForm = [
      "The lesson plan's ARES IDs are not in the right form. Upload the newer version of the plan to build its presentation.",
    ]
    const otherLesson = [
      'This presentation was made for a different lesson. Upload the presentation made for this lesson.',
    ]

    // Without IDs of its own the spec cannot disagree, so only the form check can refuse these.
    const { unitId: _unitId, lessonId: _lessonId, ...unnamed } = spec
    const badUnit = pilotV2Plan()
    badUnit.META.unitId = 'ARES-U-bad'
    expect(await refusal(badUnit, unnamed)).toEqual(badForm)
    const badLesson = pilotV2Plan()
    badLesson.LESSONS[8]!.lessonId = 'lesson-9'
    expect(await refusal(badLesson, unnamed)).toEqual(badForm)
    expect(await refusal(pilotV2Plan(), unnamed)).toBeNull()

    const otherUnit = pilotV2Plan()
    otherUnit.META.unitId = `ARES-U-${randomIdSeed()}00`
    expect(await refusal(otherUnit)).toEqual(otherLesson)
    expect(await refusal(pilotV2Plan(), { ...spec, unitId: otherUnit.META.unitId })).toEqual(
      otherLesson,
    )
  }, 30_000)

  it('names the lesson a spec was made for when the plan says another', async () => {
    const plan = pilotV2Plan()
    const refusal = await buildDeck(pilotV2[1].spec, plan, 9, await stubArt(pilotV2[1].spec))
      .then(() => null)
      .catch((error: DeckBuildError) => error.lines)
    expect(refusal).toEqual([
      'This presentation was made for a different lesson. Upload the presentation made for this lesson.',
    ])
  }, 30_000)

  it('names a picture Lesson3 does not have', async () => {
    const { spec } = pilotV2[9]
    const art = await stubArt(spec)
    const [missing] = [...art.keys()].filter((id) => id !== spec.hero.art_id)
    art.delete(missing!)
    const refusal = await buildDeck(spec, pilotV2Plan(), 9, art)
      .then(() => null)
      .catch((error: DeckBuildError) => error.lines)
    expect(refusal).toEqual([
      expect.stringContaining(
        `The picture “${missing}” is missing. Ask an administrator to upload the files again.`,
      ),
    ])
  }, 30_000)
})
