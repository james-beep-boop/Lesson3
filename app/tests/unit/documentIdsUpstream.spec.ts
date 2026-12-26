/**
 * Issue 1284: the four documents Mark's generator also builds are the same bytes as his. The hashes are
 * of his files made with `markknit/cbe-generation-system` @ 59481c4a.
 */
import { createHash } from 'node:crypto'

import { expect, it } from 'vitest'

import sample from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { bundleToAresData } from '../../src/generator/adapter'
import { generateBundleDocx } from '../../src/generator/index'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { LessonBundleVersion } from '../../src/payload-types'

const UPSTREAM = {
  lessonSequence: 'de89b65239a524954b957e4ff2adc46af01a26c6446bbe09e43be814b8605e2a',
  finalExplanation: '4089b0d871e449991a40db813c35d795b345d45ebdbff24ea3bebf12c38f59d4',
  teacherKey: '342db740ccfe82e43549e99f613c2b986ae442ef15097f49957ce7b60ba625ab',
  summaryTable: '8e07ea2dc6b9a488608fdcab48621d0d6b9e267d063de95c3f5270dc6057a334',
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
