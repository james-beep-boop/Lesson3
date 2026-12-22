// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import SupportingFileDownload from '@/components/SupportingFileDownload'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('fetches a stored document, shows Preparing…, and saves it under its title', async () => {
  let answer!: (response: Response) => void
  const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)))
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: () => 'blob:document',
      revokeObjectURL: vi.fn(),
    }),
  )
  const saved: string[][] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push([this.href, this.download])
  })
  render(
    <SupportingFileDownload
      file={{ id: 1, kind: 'quick-check', title: 'Quick check', filename: 'stored 1.pdf' }}
    />,
  )

  fireEvent.click(screen.getByRole('button', { name: 'Quick check' }))
  expect(fetchMock).toHaveBeenCalledWith('/api/supporting-files/file/stored%201.pdf', {
    credentials: 'same-origin',
  })
  fireEvent.click(screen.getByRole('button', { name: 'Preparing…' }))
  expect(fetchMock).toHaveBeenCalledTimes(1)
  // Payload sends stored files as a bare `attachment`, with no file name.
  answer(new Response('%PDF', { headers: { 'content-disposition': 'attachment' } }))
  expect(await screen.findByRole('button', { name: 'Quick check' })).toBeTruthy()
  expect(saved).toEqual([['blob:document', 'Quick check.pdf']])

  fireEvent.click(screen.getByRole('button', { name: 'Quick check' }))
  answer(Response.json({ errors: [{ message: 'File not found.' }] }, { status: 404 }))
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Could not download Quick check. File not found.',
  )
  expect(saved).toHaveLength(1)
})
