import Ajv from 'ajv'
import { describe, expect, it } from 'vitest'

import { deckAidsErrors, deckAidsSchema, deckAidsWarnings } from '../../src/decks/aids'

const valid = {
  aids: [
    {
      kind: 'reference_sheet',
      title: 'Cell structures',
      slide: 'Inside the cell',
      intro: 'Use this sheet to compare cells.',
      sections: [
        {
          heading: 'Compare',
          text: 'Plant cells have a wall.',
          table: [
            ['Feature', 'Plant'],
            ['Cell wall', 'Yes'],
          ],
          cards: ['Cell wall', 'Nucleus'],
          lines: 2,
        },
      ],
      answers: ['A plant cell has a cell wall.'],
    },
  ],
}

describe('teacher aids schema', () => {
  it('accepts a valid aids file against the exported JSON schema', () => {
    const validate = new Ajv({ allErrors: true }).compile(deckAidsSchema)
    expect(validate(valid), JSON.stringify(validate.errors)).toBe(true)
    expect(deckAidsErrors(valid)).toEqual([])
  })

  it('requires the aids list and all required fields on each aid', () => {
    expect(deckAidsErrors({})).toContain('aids: required field missing')
    for (const key of ['kind', 'title', 'slide', 'intro', 'sections']) {
      const aid = { ...valid.aids[0] }
      delete (aid as Record<string, unknown>)[key]
      expect(deckAidsErrors({ aids: [aid] })).toContain(`aids[0].${key}: required field missing`)
    }
  })

  it('rejects unknown keys at every level', () => {
    expect(deckAidsErrors({ ...valid, extra: true })).toContain('extra: unexpected key')
    expect(
      deckAidsErrors({
        aids: [{ ...valid.aids[0], sections: [{ ...valid.aids[0].sections[0], extra: 1 }] }],
      }),
    ).toContain('aids[0].sections[0].extra: unexpected key')
  })

  it('accepts only lower case underscore names for kind', () => {
    expect(deckAidsErrors({ aids: [{ ...valid.aids[0], kind: 'Reference-Sheet' }] })).toEqual(
      expect.arrayContaining([expect.stringContaining('aids[0].kind')]),
    )
  })

  it('requires each table row to contain at least one cell', () => {
    expect(
      deckAidsErrors({
        aids: [{ ...valid.aids[0], sections: [{ table: [[]] }] }],
      }),
    ).toContain('aids[0].sections[0].table[0]: has 0 item(s), needs at least 1')
  })

  it('bounds string length and collection sizes', () => {
    expect(deckAidsErrors({ aids: [{ ...valid.aids[0], title: 'x'.repeat(20_001) }] })).toContain(
      'aids[0].title: exceeds the maximum length of 20000 characters',
    )
    expect(deckAidsErrors({ aids: Array(11).fill(valid.aids[0]) })).toContain(
      'aids: has 11 item(s), maximum is 10',
    )
    expect(
      deckAidsErrors({
        aids: [
          {
            ...valid.aids[0],
            sections: [{ lines: 61 }],
          },
        ],
      }),
    ).toContain('aids[0].sections[0].lines: 61 exceeds maximum 60')
  })

  it('accepts Markdown and HTML as literal text without changing it', () => {
    const withMarkup = {
      aids: [
        {
          ...valid.aids[0],
          intro: '**Bold** [link](https://example.org) <b>HTML</b>',
          sections: [{ text: '# Heading\n<img src="x">' }],
        },
      ],
    }
    expect(deckAidsErrors(withMarkup)).toEqual([])
    expect(withMarkup.aids[0]?.intro).toBe('**Bold** [link](https://example.org) <b>HTML</b>')
    expect(withMarkup.aids[0]?.sections[0]?.text).toBe('# Heading\n<img src="x">')
  })

  it('warns once for each aid whose slide title is absent from the spec', () => {
    expect(
      deckAidsWarnings(
        { aids: [{ ...valid.aids[0] }, { ...valid.aids[0], slide: 'Missing slide' }] },
        { slides: [{ title: 'Inside the cell' }] },
      ),
    ).toEqual(['aids[1].slide: "Missing slide" is not a slide title in the presentation file'])
  })
})
