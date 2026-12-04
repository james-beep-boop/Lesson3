// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { UploadForm } from '@/app/(frontend)/ares-upload/UploadForm'
import type { UploadReport } from '@/ingest/aresUpload/types'

function transferFiles(...names: string[]) {
  const transfer = new DataTransfer()
  for (const name of names) transfer.items.add(new File(['contents'], name))
  return transfer
}

function choose(input: HTMLInputElement, ...names: string[]) {
  // Assign through the DOM setter so changing input.value clears files as it does in a browser.
  input.files = transferFiles(...names).files
  fireEvent.change(input)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps the active picker populated and clears both pickers on drop', () => {
  render(<UploadForm />)
  const files = screen.getByLabelText<HTMLInputElement>('Files')
  const folder = screen.getByLabelText<HTMLInputElement>('Folder')

  choose(files, 'lessons.zip')
  expect(screen.getByRole('status').textContent).toBe('1 file selected.')
  expect(files.value).toMatch(/lessons\.zip$/)
  expect(folder.value).toBe('')

  choose(folder, 'plan.json', 'worksheet.pdf')
  expect(screen.getByRole('status').textContent).toBe('2 files selected.')
  expect(folder.value).toMatch(/plan\.json$/)
  expect(files.value).toBe('')

  choose(files, 'other.zip')
  expect(files.value).toMatch(/other\.zip$/)
  expect(folder.value).toBe('')

  fireEvent.drop(screen.getByRole('status').parentElement!, {
    dataTransfer: transferFiles('drop.zip', 'extra.json'),
  })
  expect(screen.getByRole('status').textContent).toBe('2 files selected.')
  expect(files.value).toBe('')
  expect(folder.value).toBe('')
})

it('puts the summary and actions above the checked files and clears the report on a new choice', async () => {
  const report: UploadReport = {
    rows: [
      { id: '1', file: 'plan.json', status: 'new', sentence: 'Add a lesson plan.' },
      { id: '2', file: 'same.json', status: 'unchanged', sentence: 'Keep the saved plan.' },
      { id: '3', file: 'update.json', status: 'replace', sentence: 'Update the saved plan.' },
      {
        id: '4',
        file: 'slides.json',
        status: 'replace',
        sentence: 'Replace the presentation.',
        individual: true,
      },
    ],
    plans: [],
    missing: [
      { subject: 'Biology', grade: 9, similarTo: [], newSubject: false, files: ['plan.json'] },
    ],
    taxonomyDecided: false,
    checkToken: 'checked',
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(report)))
  render(<UploadForm />)
  const files = screen.getByLabelText<HTMLInputElement>('Files')
  choose(files, 'lessons.zip')
  fireEvent.click(screen.getByRole('button', { name: 'Check files' }))

  const checked = within(await screen.findByRole('group', { name: 'Check the files' }))
  const checkChoices = checked.getByRole('button', { name: 'Check these choices' })
  const replaceAll = checked.getByRole('checkbox', { name: 'Replace all 1 listed' })
  fireEvent.click(replaceAll)
  const password = checked.getByLabelText('Enter your current password to replace files')
  const importButton = checked.getByRole<HTMLButtonElement>('button', { name: 'Import' })
  const firstRow = checked.getAllByRole('listitem')[0]

  expect(importButton.disabled).toBe(true)
  expect(importButton.compareDocumentPosition(firstRow)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  const replacements = checked.getByText('2 replace existing')
  expect(replacements.classList.contains('ares-upload__replace')).toBe(true)
  const summary = replacements.parentElement!
  expect(summary.textContent).toBe('4 files: 1 new, 1 unchanged, 2 replace existing.')
  const ordered = [summary, checkChoices, replaceAll, password, importButton]
  for (const [index, next] of ordered.slice(1).entries()) {
    expect(ordered[index].compareDocumentPosition(next)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  }
  const slideRow = checked.getByText('slides.json · Replaces existing').closest('li')!
  within(slideRow).getByRole('checkbox', { name: 'Replace the presentation for slides.json' })

  choose(files, 'more.zip')
  expect(screen.queryByRole('group', { name: 'Check the files' })).toBeNull()
})
