/**
 * Issue 1165: with upstream's own credits file, the four documents Mark's generator also builds are
 * the same bytes as his. The hashes are his files in `data/document_id_sample_2026-12/` of
 * `markknit/cbe-generation-system` @ 269c24446.
 *
 * In a file of its own: the vendored code reads ATTRIBUTION_YAML once, when it is first loaded.
 */
import { createHash } from 'node:crypto'

import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import sample from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { bundleToAresData } from '../../src/generator/adapter'
import { generateBundleDocx } from '../../src/generator/index'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { LessonBundleVersion } from '../../src/payload-types'

vi.hoisted(() => {
  process.env.ATTRIBUTION_YAML = `${process.cwd()}/src/generator/vendor/config/attribution.upstream.yaml`
})

// Upstream's file says `year: auto`, and Mark built the sample in 2026.
beforeAll(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T12:00:00Z') }))
afterAll(() => vi.useRealTimers())

const UPSTREAM = {
  lessonSequence: 'fc8470bde2f7e740b015471ebb42b886eb35ffb207eea5020e828134ba44ade4',
  finalExplanation: '9f17e80377105372b809a219ea5bfa895bc7f749ff4c4c5395db17c1db66dd72',
  teacherKey: '617a8cba8e8b94dc506f3a5dbf3212b64c1ac2480a4e3ca0af53a44cdab6856f',
  summaryTable: '6fcbae9c5804be69055f574e1fd399df144918f141f0b171c46662b92a41b9d8',
} as const

it("builds the sample's four upstream documents byte for byte", async () => {
  const version = rawToBundle(sample) as unknown as LessonBundleVersion
  const built = await generateBundleDocx(bundleToAresData(version))
  const hashes = Object.fromEntries(
    Object.keys(UPSTREAM).map((name) => [
      name,
      createHash('sha256')
        .update(built[name as keyof typeof UPSTREAM]!)
        .digest('hex'),
    ]),
  )
  expect(hashes).toEqual(UPSTREAM)
}, 60_000)
