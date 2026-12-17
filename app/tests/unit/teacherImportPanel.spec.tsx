// @vitest-environment jsdom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { TeacherCsvImport } from '@/components/Manage/TeacherImportPanel'

vi.mock('@payloadcms/ui', () => ({
  Button: ({ children, type }: React.ComponentProps<'button'>) => (
    <button type={type}>{children}</button>
  ),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('sends typed rows to the setup CSV import, preserving punctuation and omitting blank rows', async () => {
  const fetchMock = vi.fn(async (_url: string, _request: RequestInit) =>
    Response.json({ added: 0, notAdded: 2, rejected: [], codes: [] }),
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
  await waitFor(() => expect(screen.getByText('0 added, 2 not added')).toBeTruthy())
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(fetchMock).toHaveBeenCalledWith('/api/users/import-teachers', {
    method: 'POST',
    headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-School-Setup': '1' },
    body: expect.any(FormData),
  })
  const file = (fetchMock.mock.calls[0][1].body as FormData).get('file') as File
  const csv = await new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.readAsText(file)
  })
  expect(csv).toBe(
    'First name,Last name,Email\n"Ada, Pat","O""Neil","ada@example.test"\n"Sam","Omondi","sam@example.test"',
  )

  fireEvent.click(screen.getByRole('button', { name: 'Add more people' }))
  expect(screen.queryByText('0 added, 2 not added')).toBeNull()
  expect(
    screen.getAllByLabelText('First name').map((input) => (input as HTMLInputElement).value),
  ).toEqual(['', '', ''])
})
