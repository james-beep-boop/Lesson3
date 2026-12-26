/**
 * Issue 1285: the four documents Mark's generator also builds are the same bytes as his. The hashes are
 * of his files made with `markknit/cbe-generation-system` @ 77dd3241.
 */
import { createHash } from 'node:crypto'
import JSZip from 'jszip'

import { expect, it } from 'vitest'

import sample from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { bundleToAresData } from '../../src/generator/adapter'
import { generateBundleDocx } from '../../src/generator/index'
import { docxToSections, renderBundlePreview } from '../../src/generator/previewBundle'
import { rawToBundle } from '../../src/ingest/toBundle'
import { splitDocumentGroups } from '../../src/lib/compareGroups'
import type { LessonBundleVersion } from '../../src/payload-types'

const UPSTREAM = {
  lessonSequence: 'de89b65239a524954b957e4ff2adc46af01a26c6446bbe09e43be814b8605e2a',
  finalExplanation: 'c67759de2cc2397e336b3c015b77430401afab4d8fb9a48535b10a55141f1707',
  teacherKey: '4fc46c7d3058880747ebe59eba0fa98a814dd548f90e7c5354bd60d8e5369cd4',
  summaryTable: 'aedcb0c5920aa572e720a7bae14567dbfd23b33cea06d68b1490f855fee05b62',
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

it('keeps barred log digits in the lesson page, working-copy preview and Compare', async () => {
  const raw = structuredClone(sample)
  const equations = 'log 0.8163 = 1\u0304.9119 and log 0.08163 = 2\u0304.9119'
  raw.LESSONS[0]!.overview = equations
  const version = rawToBundle(raw) as unknown as LessonBundleVersion
  const built = await generateBundleDocx(bundleToAresData(version))
  const word = await JSZip.loadAsync(built.lessonSequence)
  const xml = await word.file('word/document.xml')!.async('string')
  expect(
    [...xml.matchAll(/<m:pos m:val="top"\/>.*?<m:t>([12])<\/m:t>/g)].map((match) => match[1]),
  ).toEqual(['1', '2'])

  const page = await docxToSections(built)
  const workingCopy = await renderBundlePreview(version)
  for (const sections of [page, workingCopy]) {
    expect(sections[0]!.html).toContain(equations)
  }
  const { label, html } = page[0]!
  expect(splitDocumentGroups(label, html).some((group) => group.html.includes(equations))).toBe(
    true,
  )
}, 60_000)
