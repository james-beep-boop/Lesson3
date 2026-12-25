import { describe, expect, it } from 'vitest'

import { csvCell } from '@/lib/csvCell'

describe('csvCell', () => {
  it.each([
    ['=1+1', "'=1+1"],
    ['+1', "'+1"],
    ['-Ann', "'-Ann"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\tName', "'\tName"],
    ['\rName', `"'\rName"`],
    [' =1', "' =1"],
  ])('puts an apostrophe before a leading formula character or tab (%j)', (value, cell) => {
    expect(csvCell(value)).toBe(cell)
  })

  it.each([
    ['Wanjiru, Ann', '"Wanjiru, Ann"'],
    ['Ann "Nyar" Otieno', '"Ann ""Nyar"" Otieno"'],
    ['=Cells, "Microscopes"', `"'=Cells, ""Microscopes"""`],
    ['line one\nline two', '"line one\nline two"'],
    ['Ñyambura', 'Ñyambura'],
    ['Name=1', 'Name=1'],
  ])('quotes metacharacters and leaves other text alone (%j)', (value, cell) => {
    expect(csvCell(value)).toBe(cell)
  })

  it('writes numbers as text and nothing for a missing value', () => {
    expect(csvCell(12)).toBe('12')
    expect(csvCell(null)).toBe('')
  })
})
