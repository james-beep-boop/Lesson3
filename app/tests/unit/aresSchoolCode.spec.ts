import { describe, expect, it } from 'vitest'
import { normalizeAresSchoolCode } from '../../src/lib/aresSchoolCode'

describe('ARES school codes', () => {
  it.each(['0035', '00356', '003567'])('normalizes a code with digits %s', (digits) => {
    expect(normalizeAresSchoolCode(`  ares-s${digits}  `)).toBe(`ARES-S${digits}`)
  })

  it.each(['ARES-0035', 'S0035', '', '   ', 'ARES-S003', 'ARES-S0035678', 'ARES-S００３５', 35])(
    'rejects %j',
    (code) => {
      expect(normalizeAresSchoolCode(code)).toBeNull()
    },
  )
})
