import { describe, expect, it } from 'vitest'

import { isSystemJunkFile } from '../../src/lib/systemJunkFile'

describe('isSystemJunkFile', () => {
  it.each([
    'a/__MACOSX/b.json',
    'a/._L01.spec.json',
    'art/._x.png',
    '.DS_Store',
    'x/Thumbs.db',
    'DESKTOP.INI',
  ])('skips %s', (path) => {
    expect(isSystemJunkFile(path)).toBe(true)
  })

  it.each(['L01.spec.json', 'art/x.png', 'a/.hidden_but_real.json', '_L01.json'])(
    'keeps %s',
    (path) => {
      expect(isSystemJunkFile(path)).toBe(false)
    },
  )
})
