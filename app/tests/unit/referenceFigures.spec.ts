import { describe, expect, it } from 'vitest'

import { referenceFigurePageIndexes } from '../../src/decks/referenceFigures'

describe('reference figure PDF pages', () => {
  it('maps figure, diagram and table slides past hidden slides 2 to 4', () => {
    const spec = {
      slides: [
        { blocks: [{ type: 'figure' }] },
        { blocks: [{ type: 'text' }] },
        { blocks: [{ type: 'diagram' }] },
        { blocks: [{ type: 'table' }] },
      ],
      safety: { rules: [] },
    }

    // PDF pages are zero-based: the first spec slide follows title, unit map and goals.
    expect(referenceFigurePageIndexes(spec)).toEqual([3, 5, 6])
  })

  it('accounts for the safety page and returns no pages when there are no figures', () => {
    expect(
      referenceFigurePageIndexes({
        slides: [{ blocks: [{ type: 'figure' }] }],
        safety: { rules: ['Wear eye protection.'] },
      }),
    ).toEqual([4])
    expect(referenceFigurePageIndexes({ slides: [{ blocks: [{ type: 'text' }] }] })).toEqual([])
  })
})
