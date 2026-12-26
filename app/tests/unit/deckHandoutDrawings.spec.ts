import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import JSZip from 'jszip'
import { expect, it } from 'vitest'

import { deckAidsErrors } from '../../src/decks/aids'
import { buildAidsZip } from '../../src/decks/buildAids'
import { readDeckUpload } from '../../src/decks/importFiles'
import { readDeckAidsFile, storeDeckAids } from '../../src/decks/storage'
import type { AresDataObject } from '../../src/generator'
import samples from '../fixtures/lesson3_builder_set_2026-12-25/handouts/expected.json'
import { xmlText } from '../helpers/attributionText'

type Sample = keyof typeof samples
const fixture = (name: Sample, file: string) =>
  readFileSync(
    new URL(`../fixtures/lesson3_builder_set_2026-12-25/handouts/${name}/${file}`, import.meta.url),
    'utf8',
  )

it.each(Object.keys(samples) as Sample[])(
  'accepts and round-trips %s and reproduces its upstream Word files',
  async (sample) => {
    const { lesson, word } = samples[sample]
    const aidsName = `L${lesson}.aids.json`
    const specName = `L${lesson}.spec.json`
    const files = [aidsName, specName].map((name) => new File([fixture(sample, name)], name))
    const {
      specs: [input],
    } = await readDeckUpload(files)
    const stored = readDeckAidsFile(storeDeckAids(input!.aids!))
    expect(JSON.stringify(stored)).toBe(JSON.stringify(JSON.parse(fixture(sample, aidsName))))

    const plan = JSON.parse(fixture(sample, 'unit.json')) as AresDataObject
    const zip = await JSZip.loadAsync(
      await buildAidsZip(input!.raw, plan, lesson, stored, new Date('2026-12-25T12:00:00Z')),
    )
    const actual = Object.fromEntries(
      await Promise.all(
        Object.values(zip.files).map(async (file) => [
          file.name,
          createHash('sha256')
            .update(await file.async('nodebuffer'))
            .digest('hex'),
        ]),
      ),
    )
    expect(actual).toEqual(word)
  },
  30_000,
)

it('prints a label in Teacher Notes when a handout has no slide', async () => {
  const name = 'section_graph'
  const { lesson } = samples[name]
  const plan = JSON.parse(fixture(name, 'unit.json')) as AresDataObject
  const spec = JSON.parse(fixture(name, `L${lesson}.spec.json`))
  const missing = { kind: 'blank_task', title: 'Try it', sections: [] }
  const blank = { ...missing, title: 'Practise again', slide: '' }
  const named = { ...missing, title: 'Discuss your answer', slide: 'Compare answers' }
  const aids = { aids: [missing, blank, named] }
  const before = JSON.stringify(aids)
  const zip = await JSZip.loadAsync(await buildAidsZip(spec, plan, lesson, aids, new Date()))
  const notes = await JSZip.loadAsync(
    await zip.file(`Lesson${lesson}_TeacherNotes.docx`)!.async('nodebuffer'),
  )
  const text = xmlText(await notes.file('word/document.xml')!.async('string'))
  expect(text).toContain('Try it (blank task), used at “No slide listed”')
  expect(text).toContain('Practise again (blank task), used at “No slide listed”')
  expect(text).toContain('Discuss your answer (blank task), used at “Compare answers”')
  expect(JSON.stringify(aids)).toBe(before)
})

it('names the handout when a histogram frequency polygon goes outside its axes', async () => {
  const name = 'section_graph'
  const { lesson } = samples[name]
  const plan = JSON.parse(fixture(name, 'unit.json')) as AresDataObject
  const spec = JSON.parse(fixture(name, `L${lesson}.spec.json`))
  const aids = {
    aids: [
      { kind: 'blank_task', title: 'First exercise', sections: [] },
      {
        kind: 'blank_task',
        title: 'Check the histogram',
        sections: [
          {
            table: [
              [
                {
                  figure: {
                    family: 'graph',
                    spec: {
                      kind: 'histogram',
                      x: { label: 'Mass (kg)', min: 0, max: 20, step: 5 },
                      y: { label: 'Frequency', unitless: true, min: 0, max: 10, step: 2 },
                      bins: [
                        { from: 0, to: 10, value: 3 },
                        { from: 10, to: 20, value: 7 },
                      ],
                      series: [
                        {
                          points: [
                            [5, 3],
                            [15, 11],
                          ],
                        },
                      ],
                    },
                  },
                },
              ],
            ],
          },
        ],
      },
    ],
  }
  expect(deckAidsErrors(aids)).toEqual([])
  await expect(buildAidsZip(spec, plan, lesson, aids, new Date())).rejects.toMatchObject({
    name: 'HandoutDrawingError',
    message: expect.stringContaining('handout 2, “Check the histogram”'),
    cause: expect.objectContaining({ stderr: expect.stringContaining('outside the axes') }),
  })
}, 15_000)
