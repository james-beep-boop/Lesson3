// @vitest-environment jsdom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encode } from 'uqr'

import { QR_OPTIONS } from '@/components/Manage/ResetLinkQr'
import { signInCodesCsv, TeacherSignInSheet } from '@/components/Manage/TeacherSignInSheet'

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
      'Change School address for teachers in Manage → School name and features.',
    )
    expect(screen.queryByRole('img')).toBeNull()
  })
})

describe('the download as CSV button (issue 1174)', () => {
  const codes = [{ id: 7, name: 'Pat Teacher', email: 'pat@example.test', code: 'ABCD-2345' }]
  const sheet = { codes, expiresAt: '2026-12-24T10:00:00.000Z', schoolAddress: null }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('says the codes can be printed or downloaded, and asks before closing', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<TeacherSignInSheet schoolName="Sample School" sheet={sheet} onClose={() => {}} />)
    expect(
      screen.getByText(
        'Print this sheet or download it now. The site cannot show these codes again after you close the sheet.',
      ),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }))
    expect(confirm).toHaveBeenCalledWith(
      'Close this sheet? Print or download it first if you still need these codes.',
    )
  })

  it('downloads the codes as a CSV file named for the Nairobi day', () => {
    // 22:30 UTC on 23 December is 01:30 on 24 December in Nairobi.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-23T22:30:00.000Z'))
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:sign-in-codes')
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })
    const downloads: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push(this.download)
    })
    render(<TeacherSignInSheet schoolName="Sample School" sheet={sheet} onClose={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'Download as CSV' }))

    expect(downloads).toEqual(['sign-in-codes-2026-12-24.csv'])
    const blob = createObjectURL.mock.calls[0][0]
    expect(blob.type).toBe('text/csv;charset=utf-8')
    expect(blob.size).toBe(new TextEncoder().encode(signInCodesCsv(codes)).length)
  })
})

describe('signInCodesCsv (issue 1174)', () => {
  it('starts with a byte order mark and a header row, and ends lines with CRLF', () => {
    const csv = signInCodesCsv([
      { id: 7, name: 'Pat Teacher', email: 'pat@example.test', code: 'ABCD-2345' },
    ])
    expect(csv).toBe('\uFEFFName,Email,Code\r\nPat Teacher,pat@example.test,ABCD-2345\r\n')
  })

  it('quotes names with commas or quotes and makes formula-like text safe', () => {
    const csv = signInCodesCsv([
      { id: 1, name: 'Wanjiru, "Ann"', email: 'a@example.test', code: 'WXYZ-1111' },
      { id: 2, name: 'Ñyambura', email: '=2+2@example.test', code: 'WXYZ-2222' },
      { id: 3, name: '+Jo', email: '-jo@example.test', code: 'WXYZ-3333' },
      { id: 4, name: '@Sam', email: 'sam@example.test', code: 'WXYZ-4444' },
      { id: 5, name: '\tTab', email: 'tab@example.test', code: 'WXYZ-5555' },
    ])
    expect(csv.split('\r\n')).toEqual([
      '\uFEFFName,Email,Code',
      '"Wanjiru, ""Ann""",a@example.test,WXYZ-1111',
      "Ñyambura,'=2+2@example.test,WXYZ-2222",
      "'+Jo,'-jo@example.test,WXYZ-3333",
      "'@Sam,sam@example.test,WXYZ-4444",
      "'\tTab,tab@example.test,WXYZ-5555",
      '',
    ])
  })
})
