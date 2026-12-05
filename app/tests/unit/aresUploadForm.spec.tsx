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
      {
        id: '4',
        file: 'slides.json',
        kind: 'deck-spec',
        status: 'replace',
        sentence: 'Replace the presentation.',
        individual: true,
      },
      { id: '5', file: 'aid.json', kind: 'teacher-aids', status: 'new', sentence: '' },
      {
        id: '1',
        file: 'plan.json',
        kind: 'lesson-plan',
        format: '1.1.0',
        status: 'new',
        sentence: 'Add a lesson plan.',
      },
      { id: '6', file: 'picture.png', kind: 'deck-art', status: 'new', sentence: '' },
      { id: '7', file: 'worksheet.pdf', kind: 'supporting-file', status: 'new', sentence: '' },
      {
        id: '2',
        file: 'same.json',
        kind: 'lesson-plan',
        format: '1.0.0',
        status: 'unchanged',
        sentence: 'Keep the saved plan.',
      },
      {
        id: '3',
        file: 'update.json',
        kind: 'lesson-plan',
        format: '1.1.0',
        status: 'replace',
        sentence: 'Update the saved plan.',
      },
      { id: '8', file: 'notes.txt', status: 'unrecognised', sentence: '' },
      { id: '9', file: 'refused.pdf', kind: 'supporting-file', status: 'refused', sentence: '' },
      {
        id: '10',
        file: 'older.json',
        kind: 'lesson-plan',
        format: '1.0.0',
        status: 'unchanged',
        olderRelease: true,
        sentence: '',
      },
      { id: '11', file: 'more-slides.json', kind: 'lesson-deck', status: 'new', sentence: '' },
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
  const importButton = checked.getByRole<HTMLButtonElement>('button', {
    name: 'Check these choices first',
  })
  const firstRow = checked.getByText('plan.json · New')

  expect(importButton.disabled).toBe(true)
  expect(importButton.compareDocumentPosition(firstRow)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(checked.getByText('Found 11 files:')).toBeTruthy()
  const summary = checked.getByRole('list', { name: 'Files found' })
  for (const replacement of within(summary).getAllByText('1 replaces existing')) {
    expect(replacement.classList.contains('ares-upload__replace')).toBe(true)
  }
  expect(
    within(summary)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual([
    'Lesson plans: 4 (formats 1.0.0, 1.1.0): 1 new, 1 already here and identical, 1 replaces existing, 1 older and skipped',
    'Presentations: 2: 1 new, 1 replaces existing',
    'Teacher aids: 1: 1 new',
    'Presentation pictures: 1: 1 new',
    'Other files: 1: 1 new',
    'Not recognised or refused: 2',
  ])
  const headings = checked.getAllByRole('heading')
  expect(headings.map((heading) => heading.textContent)).toEqual([
    'Lesson plans',
    'Presentations',
    'Teacher aids',
    'Presentation pictures',
    'Other files',
    'Not recognised or refused',
  ])
  const rows = headings.map((heading) =>
    within(heading.parentElement!)
      .getAllByRole('listitem')
      .map((item) => item.querySelector('strong')?.textContent),
  )
  expect(rows).toEqual([
    [
      'plan.json · New',
      'same.json · Already here, identical',
      'update.json · Replaces existing',
      'older.json · Older release, skipped',
    ],
    ['slides.json · Replaces existing', 'more-slides.json · New'],
    ['aid.json · New'],
    ['picture.png · New'],
    ['worksheet.pdf · New'],
    ['notes.txt · Not recognised', 'refused.pdf · Refused'],
  ])
  expect(checked.queryByText(/unchanged/i)).toBeNull()
  const ordered = [summary, checkChoices, replaceAll, password, importButton]
  for (const [index, next] of ordered.slice(1).entries()) {
    expect(ordered[index].compareDocumentPosition(next)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  }
  const slideRow = checked.getByText('slides.json · Replaces existing').closest('li')!
  within(slideRow).getByRole('checkbox', { name: 'Replace the presentation for slides.json' })

  choose(files, 'more.zip')
  expect(screen.queryByRole('group', { name: 'Check the files' })).toBeNull()
})

it('explains why import is disabled and counts eligible files when enabled', async () => {
  const report: UploadReport = {
    rows: [
      {
        id: '1',
        file: 'slides.json',
        kind: 'lesson-deck',
        status: 'replace',
        sentence: 'Replace the presentation.',
        picker: true,
      },
    ],
    plans: [{ id: 42, label: 'Grade 9 Biology', lessons: [{ number: 1, title: 'Cells' }] }],
    missing: [],
    taxonomyDecided: true,
    checkToken: 'checked',
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(report)),
  )
  render(<UploadForm />)
  choose(screen.getByLabelText<HTMLInputElement>('Files'), 'slides.json')
  fireEvent.click(screen.getByRole('button', { name: 'Check files' }))
  const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
  await screen.findByRole('button', { name: 'Nothing to import' })
  expect(button('Nothing to import').disabled).toBe(true)

  fireEvent.click(screen.getByRole('checkbox', { name: 'Replace all 1 listed' }))
  const password = screen.getByLabelText('Enter your current password to replace files')
  fireEvent.change(password, { target: { value: ' ' } })
  expect(button('Enter your password to import').disabled).toBe(true)
  fireEvent.change(password, { target: { value: 'password-for-test' } })
  expect(button('Import 1 file').disabled).toBe(false)

  fireEvent.change(screen.getByLabelText('Sub-strand'), { target: { value: '42' } })
  expect(button('Check these choices first').disabled).toBe(true)
})
