import sharp from 'sharp'

import { deckArtIds } from '../../src/decks/spec'
import bundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import l01Aids from '../fixtures/pilot-bio-2-1/L01.aids.json'
import l01Ids from '../fixtures/pilot-bio-2-1/L01.ids.json'
import l01Spec from '../fixtures/pilot-bio-2-1/L01.spec.json'
import l09Aids from '../fixtures/pilot-bio-2-1/L09.aids.json'
import l09Ids from '../fixtures/pilot-bio-2-1/L09.ids.json'
import l09Spec from '../fixtures/pilot-bio-2-1/L09.spec.json'

/**
 * Mark's pilot package (P2 branch `p2/pilot-v2-cfu-2026-12-09` @ 5ea4959b, issue 712): Biology SS2.1
 * Plant Nutrition, Lesson 1 (no check for understanding) and Lesson 9 (one two-part check). Each has
 * its spec, aids and IDs file exactly as P2 wrote them.
 */
export const pilotV2 = {
  1: { spec: l01Spec, aids: l01Aids, ids: l01Ids },
  9: { spec: l09Spec, aids: l09Aids, ids: l09Ids },
} as const

/** The Crockford base-32 letters ARES IDs use (no I, L, O or U), as build_deck.js checks them. */
const ID_LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** Six random ID letters, so plans made by different tests never share an ID. */
export const randomIdSeed = () =>
  Array.from({ length: 6 }, () => ID_LETTERS[Math.floor(Math.random() * 32)]).join('')

/**
 * Raw ARES lesson data (contract 1.2.0) with unit ID `ARES-U-<seed>00` and lesson IDs
 * `ARES-L-<seed><nn>` (`nn` the lesson number), from raw data without IDs such as the vendored pilot
 * bundle. The new deck builder refuses lesson data without IDs (issue 712).
 */
export function withAresIds<T extends { META: object; LESSONS: { number: number }[] }>(
  raw: T,
  seed = randomIdSeed(),
): Omit<T, 'META' | 'LESSONS'> & {
  schemaVersion: string
  META: T['META'] & { unitId: string }
  LESSONS: (T['LESSONS'][number] & { lessonId: string })[]
} {
  return {
    ...structuredClone(raw),
    schemaVersion: '1.2.0',
    META: { ...structuredClone(raw.META), unitId: `ARES-U-${seed}00` },
    LESSONS: raw.LESSONS.map((lesson) => ({
      ...structuredClone(lesson),
      lessonId: `ARES-L-${seed}${String(lesson.number).padStart(2, '0')}`,
    })),
  }
}

/**
 * The lesson data the pilot specs were written for: a 1.2.0 plan of the ten SS2.1 lessons, titled as
 * the specs' unit map, 40 minutes each, carrying the specs' unit ID and the IDs of Lessons 1 and 9.
 * The words and resource links of each lesson come from the vendored Cell Structure plan, so it can
 * be stored as a lesson plan version too; the builder reads only the titles, durations, IDs and
 * resources from it.
 */
export function pilotV2Plan() {
  const plan = withAresIds(plantNutritionLessons())
  plan.META.unitId = l09Ids.unitId
  plan.LESSONS[0]!.lessonId = l01Ids.lessonId
  plan.LESSONS[8]!.lessonId = l09Ids.lessonId
  return plan
}

/**
 * The pilot package and its lesson data with IDs of a test's own (`seed`, as {@link withAresIds}),
 * everywhere P2 wrote its IDs, so tests sharing a database never import the same ARES IDs.
 */
export function pilotV2Release(seed = randomIdSeed()) {
  const renamed = new Map([
    [l09Ids.unitId, `ARES-U-${seed}00`],
    [l01Ids.lessonId, `ARES-L-${seed}01`],
    [l09Ids.lessonId, `ARES-L-${seed}09`],
  ])
  const reId = <T>(value: T): T =>
    JSON.parse(
      JSON.stringify(value).replace(/ARES-[UL]-[0-9A-Z]{8}/g, (id) => renamed.get(id) ?? id),
    ) as T
  return {
    plan: withAresIds(plantNutritionLessons(), seed),
    1: reId(pilotV2[1]),
    9: reId(pilotV2[9]),
  }
}

/** The ten SS2.1 lessons without IDs, as {@link pilotV2Plan} describes them. */
function plantNutritionLessons() {
  const template = bundle.LESSONS[0]!
  return {
    ...structuredClone(bundle),
    META: {
      ...bundle.META,
      substrand_id: l09Ids.substrand_id,
      substrand_name: l09Ids.substrand_name,
      filePrefix: 'Biology_Plant_Nutrition',
    },
    LESSONS: l09Spec.unit_map_titles.map((title, index) => ({
      ...structuredClone(template),
      number: index + 1,
      title,
    })),
  }
}

/**
 * A small plain PNG for every picture a spec names. Mark's pictures are not in the pilot package
 * yet, and the builder refuses a deck with a missing picture.
 */
export async function stubArt(spec: Record<string, unknown>): Promise<Map<string, Buffer>> {
  const art = new Map<string, Buffer>()
  for (const [index, id] of [...deckArtIds(spec)].entries()) {
    art.set(
      id,
      await sharp({
        create: { width: 16, height: 9, channels: 3, background: { r: 40 * index, g: 120, b: 80 } },
      })
        .png()
        .toBuffer(),
    )
  }
  return art
}
