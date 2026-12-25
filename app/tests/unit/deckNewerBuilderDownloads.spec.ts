/**
 * Issue 1277: until the builder that draws the new slide fields arrives, a download of a presentation
 * that uses one says why, for one file and for the ZIP of all of them.
 */
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Endpoint } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { downloadDeckEndpoint } from '../../src/endpoints/downloadDeck'
import { preparePlanDecksEndpoint } from '../../src/endpoints/downloadPlanDecks'
import { storeDeckSpec } from '../../src/decks/storage'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

vi.mock('../../src/lib/rateLimit', () => ({ enforceUserRateLimit: async () => null }))

const NEWER = "This presentation needs a newer version of Content Manager's slide builder."

let dir: string
beforeAll(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'lesson3-newer-builder-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', dir)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await fs.rm(dir, { recursive: true, force: true })
})

const pilot = pilotDeckSpec()
const onFirstSlide = (change: (slide: (typeof pilot.slides)[number]) => object) => ({
  ...pilot,
  slides: pilot.slides.map((slide, index) => (index ? slide : change(slide))),
})
const vectors = [{ name: 'KW', rows: ['−6', '5'] }]
const uses: [string, Record<string, unknown>][] = [
  ['no title picture', { ...pilot, hero: { omit_art: true } }],
  [
    'a materials line',
    onFirstSlide((slide) => ({ ...slide, materials_cue: 'Task GS12 is in the document.' })),
  ],
  [
    'column vectors',
    onFirstSlide((slide) => ({
      ...slide,
      blocks: slide.blocks.map((block) => ({ ...block, vectors })),
    })),
  ],
]

function call(endpoint: Endpoint, spec: Record<string, unknown>, as: string) {
  const records: Record<string, { id: number } & Record<string, unknown>> = {
    decks: { id: 3, officialVersion: 7, lessonPlan: 5, substrandId: '1.1', lessonNumber: 1 },
    'deck-versions': {
      id: 7,
      deck: 3,
      createdAt: '2026-12-07T00:00:00.000Z',
      spec: storeDeckSpec(spec),
      aids: [{ title: 'Handout' }],
    },
    'lesson-plans': { id: 5, officialVersion: 11 },
    'lesson-bundle-versions': {
      id: 11,
      lessonPlan: 5,
      meta: { substrand_id: '1.1', filePrefix: 'Plan' },
      lessons: [{ number: 1 }],
    },
  }
  const payload = {
    findByID: async ({ collection }: { collection: string }) => records[collection],
    find: async ({ collection }: { collection: string }) => ({
      docs: records[collection] ? [records[collection]] : [],
    }),
    logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
  }
  const id = endpoint === downloadDeckEndpoint ? '3' : '11'
  return endpoint.handler({
    user: { id: 1, collection: 'users' },
    routeParams: { id },
    query: { as },
    payload,
  } as never)
}

describe.each(uses)('downloading a presentation with %s', (_, spec) => {
  it.each(['pptx', 'pdf', 'aids'])('says that it needs a newer builder (%s)', async (as) => {
    await expect(call(downloadDeckEndpoint, spec, as)).rejects.toMatchObject({
      status: 422,
      message: NEWER,
    })
  })

  it('says so, and for which lesson, when all presentations are downloaded', async () => {
    await expect(call(preparePlanDecksEndpoint, spec, 'pdf')).rejects.toMatchObject({
      status: 422,
      message: `Lesson 1: ${NEWER} Download the other presentations one at a time.`,
    })
  })
})
