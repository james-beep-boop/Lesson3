/** The school address for teachers (issue 979): an origin only, normalised, or refused. */
import { describe, expect, it } from 'vitest'

import { normalizeSchoolAddress, SCHOOL_ADDRESS_HINT } from '../../src/lib/schoolAddress'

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

  it('names the example in its hint', () => {
    expect(SCHOOL_ADDRESS_HINT).toBe(
      'Enter the address teachers type to open Maandalio, for example http://ares.local:3001',
    )
  })
})
