// @vitest-environment jsdom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { TeacherCsvImport } from '@/components/Manage/TeacherImportPanel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function readCsv(file: File) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.readAsText(file)
  })
}

it('offers CSV, text and Excel uploads and explains the optional heading row', async () => {
  render(<TeacherCsvImport apiBase="/api" schoolName={null} />)
  const file = screen.getByLabelText('Or choose a file')
  expect(file.getAttribute('accept')).toBe('.csv,.txt,.tsv,.xlsx,.xls')
  expect(
    screen.getByText(
      'A CSV or Excel file with the columns First name, Last name, Email and, if you like, Password. A heading row is optional. Up to 500 people at a time. Use at least 8 characters for each password.',
    ),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^Add people$/ }))
  await screen.findByText('Type at least one person or choose a file.')
})

it('sends typed rows to the setup CSV import, preserving punctuation and omitting blank rows', async () => {
  const fetchMock = vi.fn(async (_url: string, _request: RequestInit) =>
    Response.json({ added: 0, ready: 0, withCodes: 0, notAdded: 2, rejected: [], codes: [] }),
  )
  vi.stubGlobal('fetch', fetchMock)
  render(<TeacherCsvImport setup apiBase="/api" schoolName={null} />)

  const firstNames = screen.getAllByLabelText('First name')
  const lastNames = screen.getAllByLabelText('Last name')
  const emails = screen.getAllByLabelText('Email')
  expect(firstNames).toHaveLength(3)
  fireEvent.change(firstNames[0], { target: { value: 'Ada, Pat' } })
  fireEvent.change(lastNames[0], { target: { value: 'O"Neil' } })
  fireEvent.change(emails[0], { target: { value: 'ada@example.test' } })
  fireEvent.change(firstNames[2], { target: { value: 'Sam' } })
  fireEvent.change(lastNames[2], { target: { value: 'Omondi' } })
  fireEvent.change(emails[2], { target: { value: 'sam@example.test' } })

  fireEvent.click(screen.getByRole('button', { name: /^Add people$/ }))
  await waitFor(() =>
    expect(
      screen.getByText('Added 0 people: 0 ready to use, 0 with sign-in codes. 2 not added.'),
    ).toBeTruthy(),
  )
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(fetchMock).toHaveBeenCalledWith('/api/users/import-teachers', {
    method: 'POST',
    headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-School-Setup': '1' },
    body: expect.any(FormData),
  })
  const file = (fetchMock.mock.calls[0][1].body as FormData).get('file') as File
  const csv = await readCsv(file)
  expect(csv).toBe(
    'First name,Last name,Email\n"Ada, Pat","O""Neil","ada@example.test"\n"Sam","Omondi","sam@example.test"',
  )

  fireEvent.click(screen.getByRole('button', { name: 'Add more people' }))
  expect(
    screen.queryByText('Added 0 people: 0 ready to use, 0 with sign-in codes. 2 not added.'),
  ).toBeNull()
  expect(
    screen.getAllByLabelText('First name').map((input) => (input as HTMLInputElement).value),
  ).toEqual(['', '', ''])
})

it('identifies skipped typed rows and offers just those rows to correct and resend', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        added: 1,
        ready: 0,
        withCodes: 1,
        notAdded: 2,
        rejected: [
          { line: 3, reason: 'This email already has an account.' },
          { line: 4, reason: 'First or last name is missing.' },
        ],
        codes: [{ id: 1, name: 'Ada Ouma', email: 'ada@example.test', code: 'ABCD-2345' }],
        expiresAt: '2026-12-31T12:00:00Z',
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        added: 0,
        ready: 0,
        withCodes: 0,
        notAdded: 2,
        rejected: [
          { line: 2, reason: 'This email already has an account.' },
          { line: 3, reason: 'This email already has an account.' },
        ],
        codes: [],
      }),
    )
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  render(<TeacherCsvImport apiBase="/api" schoolName={null} />)
  fireEvent.click(screen.getByRole('button', { name: 'Remove person 1' }))
  fireEvent.click(screen.getByRole('button', { name: '+ Add another person' }))
  fireEvent.click(screen.getByRole('button', { name: '+ Add another person' }))
  fireEvent.click(screen.getByRole('button', { name: '+ Add another person' }))

  function fill(index: number, values: string[]) {
    for (const [field, label] of ['First name', 'Last name', 'Email'].entries()) {
      fireEvent.change(screen.getAllByLabelText(label)[index], {
        target: { value: values[field] },
      })
    }
  }
  fill(0, ['Ada', 'Ouma', 'ada@example.test'])
  fill(3, ['Sam', 'O"Neil', 'sam@example.test'])
  fill(4, ['', 'Pat, Jr.', 'pat@example.test'])
  const password = screen.getAllByLabelText<HTMLInputElement>('Password (optional)')[3]
  const secret = 'a secret,"quoted"'
  expect(password.type).toBe('password')
  fireEvent.change(password, { target: { value: secret } })
  fireEvent.click(screen.getAllByRole('button', { name: 'Show password' })[3])
  expect(password.type).toBe('text')
  const mustChange = screen.getByRole<HTMLInputElement>('checkbox', {
    name: 'Ask them to choose their own password when they first sign in',
  })
  expect(mustChange.checked).toBe(false)
  fireEvent.click(mustChange)

  fireEvent.click(screen.getByRole('button', { name: /^Add people$/ }))
  await screen.findByText(
    'Row 4 (Sam O"Neil sam@example.test) — This email already has an account.',
  )
  await screen.findByText('Row 5 (Pat, Jr. pat@example.test) — First or last name is missing.')
  expect(screen.queryByText(secret, { exact: false })).toBeNull()
  const submitted = fetchMock.mock.calls[0][1].body as FormData
  expect(submitted.get('mustChangePassword')).toBe('1')
  expect(await readCsv(submitted.get('file') as File)).toContain(
    '"Sam","O""Neil","sam@example.test",' + '"' + secret.replaceAll('"', '""') + '"',
  )
  fireEvent.click(screen.getByRole('button', { name: 'Close sheet' }))
  fireEvent.click(screen.getByRole('button', { name: 'Fix skipped rows' }))
  expect(
    screen.queryByText('Added 1 person: 0 ready to use, 1 with a sign-in code. 2 not added.'),
  ).toBeNull()

  for (const [label, expected] of [
    ['First name', ['Sam', '']],
    ['Last name', ['O"Neil', 'Pat, Jr.']],
    ['Email', ['sam@example.test', 'pat@example.test']],
  ] as const) {
    expect(screen.getAllByLabelText<HTMLInputElement>(label).map(({ value }) => value)).toEqual(
      expected,
    )
  }
  expect(
    screen.getAllByLabelText<HTMLInputElement>('Password (optional)').map(({ value }) => value),
  ).toEqual(['', ''])
  fill(0, ['Sam', 'O"Neil', 'another@example.test'])
  fill(1, ['Kim', 'Pat, Jr.', 'pat@example.test'])
  fireEvent.click(screen.getByRole('button', { name: /^Add people$/ }))
  await screen.findByText('Added 0 people: 0 ready to use, 0 with sign-in codes. 2 not added.')
  const file = fetchMock.mock.calls[1][1].body.get('file') as File
  const csv = await readCsv(file)
  expect(csv).toBe(
    'First name,Last name,Email\n"Sam","O""Neil","another@example.test"\n"Kim","Pat, Jr.","pat@example.test"',
  )
})

it('prints the school address the server sent with the codes (issue 979)', async () => {
  // The page never knew this address: it was saved after the page loaded, and the server read it
  // when it made the codes.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        added: 1,
        ready: 0,
        withCodes: 1,
        notAdded: 0,
        rejected: [],
        codes: [{ id: 1, name: 'Ada Ouma', email: 'ada@example.test', code: 'ABCD-2345' }],
        expiresAt: '2026-12-31T12:00:00Z',
        schoolAddress: 'http://ares.local:3001',
      }),
    ),
  )
  render(<TeacherCsvImport apiBase="/api" schoolName={null} />)
  fireEvent.change(screen.getAllByLabelText('First name')[0], { target: { value: 'Ada' } })
  fireEvent.change(screen.getAllByLabelText('Last name')[0], { target: { value: 'Ouma' } })
  fireEvent.change(screen.getAllByLabelText('Email')[0], { target: { value: 'ada@example.test' } })
  fireEvent.click(screen.getByRole('button', { name: /^Add people$/ }))
  await waitFor(() =>
    expect(screen.getByRole('link', { name: 'http://ares.local:3001/login' })).toBeTruthy(),
  )
})

it('offers no sheet or replacement codes when all added people are ready', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ added: 1, ready: 1, withCodes: 0, notAdded: 0, rejected: [], codes: [] }),
    ),
  )
  render(<TeacherCsvImport apiBase="/api" schoolName={null} />)
  fireEvent.change(screen.getAllByLabelText('First name')[0], { target: { value: 'Ada' } })
  fireEvent.change(screen.getAllByLabelText('Last name')[0], { target: { value: 'Ouma' } })
  fireEvent.change(screen.getAllByLabelText('Email')[0], { target: { value: 'ada@example.test' } })
  fireEvent.change(screen.getAllByLabelText('Password (optional)')[0], {
    target: { value: 'initial password' },
  })
  fireEvent.click(screen.getByRole('button', { name: /^Add people$/ }))
  await screen.findByText('Added 1 person: 1 ready to use, 0 with sign-in codes. 0 not added.')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: /New codes/ })).toBeNull()
})
