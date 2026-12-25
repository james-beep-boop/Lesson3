/** The school address for teachers (issue 979): an origin only, normalised, or refused. */
import { describe, expect, it } from 'vitest'

import {
  MAX_SCHOOL_ADDRESS_LENGTH,
  normalizeSchoolAddress,
  SCHOOL_ADDRESS_HINT,
} from '../../src/lib/schoolAddress'

describe('normalizeSchoolAddress', () => {
  it.each([
    ['http://ares.local:3001', 'http://ares.local:3001'],
    ['https://test.kenyalessons.org', 'https://test.kenyalessons.org'],
    ['http://10.42.0.1:3001', 'http://10.42.0.1:3001'],
    ['HTTP://ARES.local:3001/', 'http://ares.local:3001'],
    ['  https://Ares.Local/  ', 'https://ares.local'],
    ['http://[::1]:3000', 'http://[::1]:3000'],
  ])('accepts %j as %j', (value, stored) => {
    expect(normalizeSchoolAddress(value)).toBe(stored)
  })

  it.each(['', '   '])('reads %j as empty', (value) => {
    expect(normalizeSchoolAddress(value)).toBe('')
  })

  it.each([
    'ares.local',
    'ares.local:3001',
    'ftp://x',
    'file:///etc/passwd',
    'http://x/path',
    'http://x/first-sign-in',
    'http://x?a=1',
    'http://x/?a=1',
    'http://x#top',
    'http://user:pw@x',
    'http://x\\y',
    'http://',
    'http://:3001',
    'http://x:99999',
    'http://a b',
    'javascript:alert(1)',
    'data:text/html,x',
    `http://${'a'.repeat(200)}.local`,
    null,
    undefined,
    3001,
    {},
  ])('refuses %j', (value) => {
    expect(normalizeSchoolAddress(value)).toBeNull()
  })

  it('applies the length limit to the stored (ASCII) form, so a stored address always passes again', () => {
    // Non-English letters are written 'xn--...' in ASCII: 159 characters as typed, 213 stored.
    const label = 'äöüéèàçñ'.repeat(3)
    const typed = `http://${Array(6).fill(label).join('.')}.ke`
    expect(typed.length).toBeLessThan(200)
    expect(new URL(typed).origin.length).toBeGreaterThan(200)
    expect(normalizeSchoolAddress(typed)).toBeNull()

    const short = `https://${'ä'.repeat(20)}.ac.ke:3001`
    const stored = normalizeSchoolAddress(short)!
    expect(stored).toMatch(/^https:\/\/xn--[a-z0-9-]+\.ac\.ke:3001$/)
    expect(normalizeSchoolAddress(stored)).toBe(stored)

    const longest = `http://${'a'.repeat(MAX_SCHOOL_ADDRESS_LENGTH - 'http://'.length)}`
    expect(normalizeSchoolAddress(longest)).toBe(longest)
    expect(normalizeSchoolAddress(`${longest}a`)).toBeNull()
  })

  it.each([
    'http://ares.local:3001',
    'HTTP://ARES.local:3001/',
    'http://[::ffff:10.42.0.1]:3001',
    `http://${'ö'.repeat(30)}.local`,
  ])('stores %j in a form that passes the check again unchanged', (value) => {
    const stored = normalizeSchoolAddress(value)!
    expect(stored).toBeTruthy()
    expect(normalizeSchoolAddress(stored)).toBe(stored)
  })

  it('names the example in its hint', () => {
    expect(SCHOOL_ADDRESS_HINT).toBe(
      'Enter the address teachers type to open Content Manager, for example http://ares.local:3001',
    )
  })
})
