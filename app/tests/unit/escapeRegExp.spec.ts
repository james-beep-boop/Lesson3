import { expect, it } from 'vitest'

import { escapeRegExp } from '../../src/lib/escapeRegExp'

it.each(['a.b', 'C:\\dir', '\\d+', 'x\\.', '^(a|b)*?$', '[a]{2}'])('matches only %s', (text) => {
  const pattern = new RegExp(`^${escapeRegExp(text)}$`)
  expect(pattern.test(text)).toBe(true)
  expect(pattern.test(`${text}x`)).toBe(false)
  // The special characters stand for themselves.
  expect(pattern.test(text.replace(/[^a-z]/gi, 'x'))).toBe(false)
})
