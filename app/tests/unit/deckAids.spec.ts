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
    for (const key of ['kind', 'title', 'sections']) {
      const aid = { ...valid.aids[0] }
      delete (aid as Record<string, unknown>)[key]
      expect(deckAidsErrors({ aids: [aid] })).toContain(`aids[0].${key}: required field missing`)
    }
  })

  it('allows a handout with neither a slide nor an introduction', () => {
    expect(
      deckAidsErrors({ aids: [{ kind: 'blank_task', title: 'Try it', sections: [] }] }),
    ).toEqual([])
  })

  const named = { family: 'geometry', spec: {} }
  const shapes = { w: 5, h: 6, alt: 'A box', shapes: [{ t: 'rect', x: 0, y: 0, w: 5, h: 6 }] }
  const malformedShape = {
    ...shapes,
    shapes: [{ t: { toString: null, valueOf: null } }],
  }
  it.each([
    [{ figure: { ...named, family: 'tree' } }, 'figure.family'],
    [{ figure: { ...named, family: null } }, 'figure.family'],
    [{ figure: { ...named, ...shapes } }, 'figure.shapes'],
    [{ figure: { w: 5, h: 6, shapes: shapes.shapes } }, 'figure.alt'],
    [{ figure: { ...shapes, shapes: [{ t: null }] } }, 'figure.shapes[0].t'],
    [{ figure: malformedShape }, 'figure.shapes[0].t'],
    [{ table: [[{ figure: malformedShape }]] }, 'table[0][0].figure.shapes[0].t'],
    [{ cards: [{ text: '', figure: malformedShape }] }, 'cards[0].figure.shapes[0].t'],
    [{ table: [[{ figure: named, text: 'Extra' }]] }, 'table[0][0].text'],
    [{ cards: [{ figure: named }] }, 'cards[0].text'],
    [
      { cards: [{ text: 'Long', figure: { ...named, spec: { label: 'x'.repeat(100_000) } } }] },
      'cards[0].figure',
    ],
    [
      { figure: { ...shapes, shapes: [{ ...shapes.shapes[0], fill: 'bad' }] } },
      'figure.shapes[0].fill',
    ],
    [
      { figure: { ...shapes, shapes: [{ ...shapes.shapes[0], line: '000000\n' }] } },
      'figure.shapes[0].line',
    ],
    [
      { figure: { ...shapes, shapes: [{ ...shapes.shapes[0], color: 'bad' }] } },
      'figure.shapes[0].color',
    ],
    [{ figure: { ...shapes, shapes: [{ ...shapes.shapes[0], x: '4' }] } }, 'figure.shapes[0].x'],
    [
      { figure: { ...shapes, shapes: [{ ...shapes.shapes[0], y: Infinity }] } },
      'figure.shapes[0].y',
    ],
    [{ figure: { ...named, spec: { points: { A: [NaN, 0] } } } }, 'figure.spec.points.A[0]'],
    [{ figure: { family: 'grid', spec: { x: [0, 5], y: [0, 5], step: -1 } } }, 'figure.spec.step'],
    [
      { figure: { family: 'grid', spec: { x: [0, 5], y: [0, 5], labels_every: 0.0001 } } },
      'figure.spec.labels_every',
    ],
    [{ figure: { ...named, spec: { lines: [{ tick: 1001 }] } } }, 'figure.spec.lines[0].tick'],
  ])('refuses an invalid drawing field at %j', (section, path) => {
    expect(deckAidsErrors({ aids: [{ ...valid.aids[0], sections: [section] }] })).toEqual(
      expect.arrayContaining([expect.stringContaining(`aids[0].sections[0].${path}:`)]),
    )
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
