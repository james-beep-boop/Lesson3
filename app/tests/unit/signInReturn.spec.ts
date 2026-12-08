/**
 * Issue 654: `/login?next=` brings a reader back to the page a link was for, and never off the site.
 */
import { describe, expect, it } from 'vitest'

import { safeReturnPath, signInHref } from '../../src/lib/signInReturn'

describe('safeReturnPath', () => {
  it.each([
    '/',
    '/lessons/5?presentation=7#lesson-2',
    '/discuss/12',
    '/messages?deckVersion=3',
    '/lessons/5/compare?a=1&b=2',
  ])('keeps this site’s path %s', (path) => {
    expect(safeReturnPath(path)).toBe(path)
  })

  it.each([
    ['another site', 'https://evil.example/lessons/5'],
    ['a protocol-relative address', '//evil.example/'],
    ['a backslash address browsers read as another site', '/\\evil.example'],
    ['a relative path', 'lessons/5'],
    ['a script URL', 'javascript:alert(1)'],
    ['a line break', '/lessons/5\r\nSet-Cookie: x=1'],
    ['a tab', '/\t/evil.example'],
    ['the sign-in page itself', '/login'],
    ['the sign-in page with its own next', '/login?next=%2F'],
    ['nothing', ''],
    ['a repeated parameter', ['/a', '/b']],
    ['no value', undefined],
  ])('refuses %s', (_, value) => {
    expect(safeReturnPath(value)).toBeNull()
  })
})

describe('signInHref', () => {
  it('carries the whole path, query and fragment included', () => {
    const href = signInHref('/lessons/5?presentation=7#lesson-2')
    expect(href).toBe('/login?next=%2Flessons%2F5%3Fpresentation%3D7%23lesson-2')
    expect(new URL(href, 'https://x.example').searchParams.get('next')).toBe(
      '/lessons/5?presentation=7#lesson-2',
    )
  })

  it('is plain sign-in for a path that is not this site’s', () => {
    expect(signInHref('//evil.example')).toBe('/login')
  })
})
