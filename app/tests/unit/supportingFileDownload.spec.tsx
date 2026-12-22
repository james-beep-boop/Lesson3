// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import ShareMenu from '@/app/(frontend)/lessons/[id]/ShareMenu'
import SupportingFileDownload from '@/components/SupportingFileDownload'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Hold each fetch until `answer`, and list what is saved. */
function stubDownloads() {
  const answers: ((response: Response) => void)[] = []
  const fetchMock = vi.fn(() => new Promise<Response>((resolve) => answers.push(resolve)))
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
  return { fetchMock, saved, answer: (response: Response) => answers.shift()!(response) }
}

it('fetches a stored document, shows Preparing…, and saves it under its title', async () => {
  const { fetchMock, saved, answer } = stubDownloads()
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

it.each([
  ['More ▾', true],
  ['Share ▾', false],
])('stays busy when %s is closed and opened again', async (menu, simple) => {
  const { fetchMock, saved, answer } = stubDownloads()
  render(
    <ShareMenu
      planId={1}
      versionId={7}
      subStrandName="Cells"
      simple={simple}
      supportingFiles={[
        { id: 1, kind: 'quick-check', title: 'Quick check', filename: 'check.pdf' },
        { id: 2, kind: 'answer-key', title: 'Answer key', filename: 'key.pdf' },
      ]}
    />,
  )
  const toggleMenu = () => fireEvent.click(screen.getByRole('button', { name: menu }))

  toggleMenu()
  fireEvent.click(screen.getByRole('button', { name: 'Quick check' }))
  toggleMenu()
  expect(screen.queryByRole('button', { name: 'Preparing…' })).toBeNull()
  toggleMenu()
  // Only this file is busy; pressing it again asks for nothing.
  expect(screen.getByRole('button', { name: 'Answer key' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Preparing…' }))
  expect(fetchMock).toHaveBeenCalledTimes(1)
  answer(new Response('%PDF'))
  expect(await screen.findByRole('button', { name: 'Quick check' })).toBeTruthy()
  expect(saved).toEqual([['blob:document', 'Quick check.pdf']])

  // A download that fails while the menu is closed says so when it is opened, and only then.
  fireEvent.click(screen.getByRole('button', { name: 'Quick check' }))
  toggleMenu()
  answer(Response.json({ errors: [{ message: 'File not found.' }] }, { status: 404 }))
  await new Promise((resolve) => setTimeout(resolve))
  toggleMenu()
  expect(screen.getByRole('alert').textContent).toBe(
    'Could not download Quick check. File not found.',
  )
  toggleMenu()
  toggleMenu()
  expect(screen.queryByRole('alert')).toBeNull()
})
