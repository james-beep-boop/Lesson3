// @vitest-environment happy-dom

/**
 * The Manage upload row (#617). The form is mounted inside its row, and the row only
 * hides it, so a picked file, a check still running and an import's receipt all survive a collapse
 * and a reopen. Rendering the form only while the row is open would throw each of them away.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { AccordionPanel, AccordionProvider } from '@/components/Manage/Accordion'
import { UploadForm } from '@/app/(frontend)/ares-upload/UploadForm'
import { UploadIntro } from '@/app/(frontend)/ares-upload/UploadIntro'
import type { UploadReport } from '@/ingest/aresUpload/types'
import { FetchBackedXhr } from '../helpers/fetchBackedXhr'

vi.mock('next/navigation', () => ({
  usePathname: () => window.location.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}))

const report: UploadReport = {
  rows: [
    {
      id: '1',
      file: 'plan.json',
      kind: 'lesson-plan',
      format: '1.1.0',
      status: 'new',
      sentence: 'Add a lesson plan.',
    },
  ],
  plans: [],
  missing: [],
  taxonomyDecided: true,
  checkToken: 'checked',
}

function ManageUpload() {
  return (
    <AccordionProvider available={['upload']} initialOpen={['upload']}>
      <AccordionPanel id="upload" title="Upload lesson plans, presentations and documents">
        <p>One ZIP file. The site works out what each file is.</p>
        <UploadIntro siteAdmin />
        <UploadForm headingLevel="h4" />
      </AccordionPanel>
    </AccordionProvider>
  )
}

function choose(input: HTMLInputElement, name: string) {
  const transfer = new DataTransfer()
  transfer.items.add(new File(['contents'], name))
  input.files = transfer.files
  fireEvent.change(input)
}

function row() {
  return screen.getByRole('button', { name: 'Upload lesson plans, presentations and documents' })
}

function toggleRow() {
  fireEvent.click(row())
}

// The check that sends files goes by XMLHttpRequest; this one is served by the stubbed fetch.
beforeEach(() => {
  vi.stubGlobal('XMLHttpRequest', FetchBackedXhr)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps the chosen file and a check still running when the row closes and reopens', async () => {
  let answer!: (response: Response) => void
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
  )
  render(<ManageUpload />)
  expect(screen.getByText('One ZIP file. The site works out what each file is.')).toBeTruthy()
  const files = screen.getByLabelText<HTMLInputElement>('Files')
  choose(files, 'lessons.zip')
  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))

  toggleRow()
  expect(row().getAttribute('aria-expanded')).toBe('false')
  toggleRow()
  expect(row().getAttribute('aria-expanded')).toBe('true')
  expect(files.files?.length).toBe(1)
  expect(screen.getByText('1 file selected.')).toBeTruthy()

  // The check finishes after the reopen, and its report is what the reopened row shows.
  answer(Response.json(report))
  expect(await screen.findByRole('group', { name: 'Check the files' })).toBeTruthy()
  expect(screen.getByText('Lesson plans: 1 new')).toBeTruthy()
})

it('keeps the import receipt when the row closes and reopens', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(report))
      .mockResolvedValueOnce(Response.json({ ...report, confirmToken: 'confirmed' }))
      .mockResolvedValueOnce(Response.json({ ...report, imported: ['1'] })),
  )
  render(<ManageUpload />)
  choose(screen.getByLabelText<HTMLInputElement>('Files'), 'plan.json')
  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Import 1 file' }))
  expect(await screen.findByText('Imported 1 lesson plan.')).toBeTruthy()

  toggleRow()
  toggleRow()
  expect(screen.getByRole('heading', { name: 'Import report:', level: 4 })).toBeTruthy()
  expect(screen.getByText('Imported 1 lesson plan.')).toBeTruthy()
})
