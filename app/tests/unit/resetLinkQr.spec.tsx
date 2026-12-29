// @vitest-environment jsdom
/**
 * The administrator's reset link as a QR code (why: `ResetLinkQr.tsx` header). Pinned here: the
 * code encodes exactly the link on screen (checked against the encoder's own grid, so a drawing bug
 * cannot pass), it is dark on white whatever the theme, and a link a phone cannot open (localhost)
 * shows an explanation instead of a code that would fail on scan.
 */
import React from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { encode } from 'uqr'

import { QR_OPTIONS, ResetLinkQr } from '@/components/Manage/ResetLinkQr'
import { atOrigin, linkIsLoopback } from '@/lib/emailLinkBase'

afterEach(cleanup)

const LAN_LINK =
  'http://192.168.1.50:3001/reset-password?token=0123456789abcdef0123456789abcdef01234567'

/** Read the dark modules back out of the drawn path, as a set of "x,y". */
function drawnModules(d: string): Set<string> {
  return new Set([...d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => `${m[1]},${m[2]}`))
}

describe('ResetLinkQr', () => {
  it('draws exactly the modules of the link it is given, on a white square', () => {
    const { container } = render(<ResetLinkQr link={LAN_LINK} name="Amina" expiresInMinutes={60} />)
    const svg = screen.getByRole('img', { name: 'QR code of the password reset link for Amina' })
    const grid = encode(LAN_LINK, QR_OPTIONS).data
    expect(svg.getAttribute('viewBox')).toBe(`0 0 ${grid.length} ${grid.length}`)

    const expected = new Set<string>()
    grid.forEach((row, y) => row.forEach((dark, x) => dark && expected.add(`${x},${y}`)))
    const path = container.querySelector('path')
    expect(path?.getAttribute('fill')).toBe('#000')
    expect(drawnModules(path?.getAttribute('d') ?? '')).toEqual(expected)
    expect(container.querySelector('rect')?.getAttribute('fill')).toBe('#fff')
    expect(screen.getByText(/Works for 60 minutes/)).toBeTruthy()

    // The quiet zone the specification asks for really is there.
    expect(grid.length).toBe(encode(LAN_LINK, { ...QR_OPTIONS, border: 0 }).data.length + 8)
  })

  it('explains, instead of drawing a code, when the link points to this computer only', () => {
    const { container } = render(
      <ResetLinkQr link="http://localhost:3001/reset-password?token=abc" name="Amina" />,
    )
    expect(container.querySelector('svg')).toBeNull()
    expect(screen.getByRole('note').textContent).toContain('Open Manage at the school address')
  })

  it('says to change the saved school address when that is what points to this computer', () => {
    render(
      <ResetLinkQr
        link="http://localhost:3001/reset-password?token=abc"
        name="Amina"
        savedAddress
      />,
    )
    const note = screen.getByRole('note').textContent
    expect(note).toContain(
      'Change or clear School address for teachers in Manage → School name and features, then make a new password reset.',
    )
    // Reopening Manage elsewhere would not help: the saved address still wins.
    expect(note).not.toContain('Open Manage at the school address')
  })
})

describe('linkIsLoopback', () => {
  it.each([
    'http://localhost:3001/reset-password?token=a',
    'http://LOCALHOST/reset-password?token=a',
    'http://app.localhost/reset-password?token=a',
    'http://127.0.0.1:3001/reset-password?token=a',
    'http://[::1]:3001/reset-password?token=a',
    'http://0.0.0.0:3001/reset-password?token=a',
    '/reset-password?token=a',
    // Other spellings of the same addresses (issue 979 review).
    'http://[::ffff:127.0.0.1]:3000/reset-password?token=a',
    'http://[::ffff:7f00:1]:3000/reset-password?token=a',
    'http://[0:0:0:0:0:ffff:127.1.2.3]/reset-password?token=a',
    'http://[::FFFF:7F00:0001]/reset-password?token=a',
    'http://[::ffff:0.0.0.0]/reset-password?token=a',
    'http://[0:0:0:0:0:0:0:1]/reset-password?token=a',
    'http://[::]:3000/reset-password?token=a',
    'http://127.1:3000/reset-password?token=a',
    'http://2130706433/reset-password?token=a',
    'http://0x7f000001/reset-password?token=a',
  ])('treats %s as unreachable from a phone', (link) => {
    expect(linkIsLoopback(link)).toBe(true)
  })

  it.each([
    LAN_LINK,
    'http://lessons.school.local:3001/reset-password?token=a',
    'https://test.kenyalessons.org/reset-password?token=a',
    'http://[::ffff:10.42.0.1]:3001/reset-password?token=a',
    'http://[::ffff:192.168.1.50]/reset-password?token=a',
    'http://[fe80::1]/reset-password?token=a',
    'http://[2001:db8::7f00:1]/reset-password?token=a',
  ])('treats %s as reachable', (link) => {
    expect(linkIsLoopback(link)).toBe(false)
  })
})

describe('atOrigin', () => {
  const TOKEN_PATH = '/reset-password?token=0123456789abcdef'

  it.each([
    ['the configured address', `http://localhost:3001${TOKEN_PATH}`],
    ["another school's address (a cloned server)", `http://10.42.0.1:3001${TOKEN_PATH}`],
    ['no address at all', TOKEN_PATH],
  ])('moves a link from %s to the address this browser uses', (_, link) => {
    expect(atOrigin(link, 'http://ares.local:3001')).toBe(`http://ares.local:3001${TOKEN_PATH}`)
  })
})
