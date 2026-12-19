// @vitest-environment jsdom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encode } from 'uqr'

import { QR_OPTIONS } from '@/components/Manage/ResetLinkQr'
import { TeacherSignInSheet } from '@/components/Manage/TeacherSignInSheet'

vi.mock('@payloadcms/ui', () => ({
  Button: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each([
  ['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
  ['Close sheet', () => fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }))],
])('asks before discarding the codes via %s', (_label, close) => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  const onClose = vi.fn()
  render(
    <TeacherSignInSheet
      schoolName="Sample School"
      sheet={{
        codes: [{ id: 7, name: 'Pat Teacher', email: 'pat@example.test', code: 'ABCD-2345' }],
        expiresAt: '2026-12-24T10:00:00.000Z',
        schoolAddress: null,
      }}
      onClose={onClose}
    />,
  )
  close()
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByText('ABCD-2345')).toBeTruthy()
  close()
  expect(onClose).toHaveBeenCalledTimes(1)
})

describe('the address teachers open (issue 979)', () => {
  const sheet = {
    codes: [{ id: 7, name: 'Pat Teacher', email: 'pat@example.test', code: 'ABCD-2345' }],
    expiresAt: '2026-12-24T10:00:00.000Z',
  }
  // The address comes with the sheet, as the server read it when it made the codes.
  const show = (schoolAddress: string | null) =>
    render(
      <TeacherSignInSheet
        schoolName="Sample School"
        sheet={{ ...sheet, schoolAddress }}
        onClose={() => {}}
      />,
    )

  it('prints the saved address, its QR code and the school Wi-Fi steps', () => {
    show('http://ares.local:3001')
    // The ordinary sign-in page: the code is a one-time temporary password there (issue 982).
    const address = 'http://ares.local:3001/login'
    expect(screen.getByRole('link', { name: address }).getAttribute('href')).toBe(address)
    const steps = [...document.querySelectorAll('ol li')].map((item) => item.textContent)
    expect(steps).toEqual([
      'Connect to the school Wi-Fi (the ARES network).',
      `Open ${address} (or scan the code below).`,
      'Sign in with your email address and your code from this list as the password.',
      'Choose your own password.',
    ])

    const qr = screen.getByRole('img', { name: `QR code of ${address}` })
    const grid = encode(address, QR_OPTIONS).data
    const expected = new Set<string>()
    grid.forEach((row, y) => row.forEach((dark, x) => dark && expected.add(`${x},${y}`)))
    const drawn = qr.querySelector('path')?.getAttribute('d') ?? ''
    expect(
      new Set([...drawn.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => `${m[1]},${m[2]}`)),
    ).toEqual(expected)
    expect(screen.getByText('Or scan this on the school Wi-Fi')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each([null, ''])(
    'uses the address this browser is using when none is saved (%j)',
    (schoolAddress) => {
      show(schoolAddress)
      // jsdom runs at http://localhost:3000, which no phone can open: warn, and draw no QR code.
      const address = new URL('/login', window.location.origin).href
      expect(screen.getByRole('link', { name: address })).toBeTruthy()
      // No QR code is drawn, so the step does not point to one.
      expect(document.querySelectorAll('ol li')[1].textContent).toBe(`Open ${address}.`)
      expect(screen.getByRole('status').textContent).toContain('Open Manage at the school address.')
      expect(screen.queryByRole('img')).toBeNull()
    },
  )

  it('warns when the saved address is one only this computer can open', () => {
    show('http://127.0.0.1:3001')
    expect(screen.getByRole('link', { name: 'http://127.0.0.1:3001/login' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain(
      'Change School address for teachers in Manage → System → Features.',
    )
    expect(screen.queryByRole('img')).toBeNull()
  })
})
