// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { UploadForm } from '@/app/(frontend)/ares-upload/UploadForm'
import type { UploadReport, UploadRow } from '@/ingest/aresUpload/types'
import { MAX_ARES_FILES } from '@/ingest/aresUpload/limits'
import { FOLDER_READ_FAILED } from '@/app/(frontend)/ares-upload/droppedFolder'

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

/** A dropped folder whose reader hands back `batch` once, or fails with `failure`. */
function dropFolder(read: { batch?: FileSystemEntry[]; failure?: unknown }) {
  let served = false
  const folder = {
    isDirectory: true,
    isFile: false,
    createReader: () => ({
      readEntries: (ok: (entries: FileSystemEntry[]) => void, fail: (e: unknown) => void) => {
        if (read.failure) return fail(read.failure)
        ok(served ? [] : (read.batch ?? []))
        served = true
      },
    }),
  }
  fireEvent.drop(screen.getByText('You can also drop a ZIP or folder here.'), {
    dataTransfer: { items: [{ webkitGetAsEntry: () => folder }], files: [] },
  })
}

it.each([
  [
    'a drive pulled mid-read',
    new DOMException('A requested file could not be found.', 'NotFoundError'),
  ],
  ['a folder the browser may not open', new DOMException('Access denied.', 'SecurityError')],
  ['an old-style FileError', { name: 'NotReadableError', code: 1 }],
])(
  'a folder read that fails (%s) says what to do, not the browser text',
  async (_name, failure) => {
    render(<UploadForm />)
    dropFolder({ failure })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(FOLDER_READ_FAILED)
  },
)

it('a dropped folder with too many files keeps the file-count guidance', async () => {
  const file = {
    isDirectory: false,
    isFile: true,
    fullPath: '/f/plan.json',
    file: (ok: (f: File) => void) => ok(new File(['{}'], 'plan.json')),
  } as unknown as FileSystemEntry
  render(<UploadForm />)
  dropFolder({ batch: Array.from({ length: MAX_ARES_FILES + 1 }, () => file) })
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe(`Choose up to ${MAX_ARES_FILES} files at a time.`)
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
    'Supporting documents: 1: 1 new',
    'Not recognised or refused: 2',
  ])
  const headings = checked.getAllByRole('heading')
  expect(headings.map((heading) => heading.textContent)).toEqual([
    'Lesson plans',
    'Presentations',
    'Teacher aids',
    'Presentation pictures',
    'Supporting documents',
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

// Serves each request by its form action, so one test can script the whole check-and-import flow.
function serve(handlers: Record<string, () => Response | Promise<Response>>) {
  const request = vi.fn(async (_url: string, init: RequestInit) => {
    const action = (init.body as FormData).get('action') as string
    return handlers[action]()
  })
  vi.stubGlobal('fetch', request)
  return request
}

async function checkFiles(...names: string[]) {
  choose(screen.getByLabelText<HTMLInputElement>('Files'), ...names)
  fireEvent.click(screen.getByRole('button', { name: 'Check files' }))
  await screen.findByRole('group', { name: 'Check the files' })
}

const plan = {
  id: '1',
  file: 'plan.json',
  kind: 'lesson-plan',
  format: '1.1.0',
  status: 'new',
  sentence: 'Add a lesson plan.',
} as const

const checkedPlan: UploadReport = {
  rows: [{ ...plan }],
  plans: [],
  missing: [],
  taxonomyDecided: true,
  checkToken: 'checked',
}

it('resets the picker after an import and keeps the receipt with its file details collapsed', async () => {
  serve({
    check: () => Response.json(checkedPlan),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => Response.json({ ...checkedPlan, imported: ['1'] }),
  })
  render(<UploadForm />)
  await checkFiles('plan.json')
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))

  const heading = await screen.findByRole('heading', { name: 'Import report:' })
  const receipt = heading.closest('fieldset')!
  const summary = screen.getByText('Imported 1 lesson plan.')
  expect(receipt.contains(summary)).toBe(true)
  // The summary takes the filename size, set in the stylesheet, not the h2 heading's default.
  expect(summary.className).toBe('ares-upload__summary')
  expect(screen.queryByRole('heading', { name: 'Lesson plans' })).toBeNull()
  const files = screen.getByLabelText<HTMLInputElement>('Files')
  const folder = screen.getByLabelText<HTMLInputElement>('Folder')
  expect(files.value).toBe('')
  expect(folder.value).toBe('')
  expect(screen.queryByText(/file selected\./)).toBeNull()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Check files' }).disabled).toBe(true)

  const details = screen.getByText('View file details').closest('details')!
  expect(details.hasAttribute('open')).toBe(false)
  expect(within(details).getByText('plan.json')).toBeTruthy()
})

it('shows problems outside the details in a mixed result and counts the imported files by kind', async () => {
  const mixed: UploadReport = {
    rows: [
      {
        id: '1',
        file: 'plan.json',
        kind: 'lesson-plan',
        format: '1.1.0',
        status: 'new',
        sentence: 'Add a lesson plan.',
        warnings: ['plan.json has no teacher aids.'],
      },
      {
        id: '2',
        file: 'aid.json',
        kind: 'teacher-aids',
        status: 'new',
        sentence: 'Add teacher aids.',
      },
      { id: '3', file: 'picture.png', kind: 'deck-art', status: 'new', sentence: 'Add a picture.' },
      {
        id: '4',
        file: 'slides.json',
        kind: 'lesson-deck',
        status: 'check',
        sentence: 'Check which lesson this presentation is for.',
      },
      { id: '5', file: 'notes.txt', status: 'unrecognised', sentence: 'Not a known ARES file.' },
      {
        id: '6',
        file: 'other-sub-strand/art/picture.png',
        kind: 'deck-art',
        status: 'info',
        sentence: 'Same picture as picture.png; uploaded once.',
      },
    ],
    plans: [],
    missing: [],
    taxonomyDecided: true,
    checkToken: 'checked',
  }
  serve({
    check: () => Response.json(mixed),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => Response.json({ ...mixed, imported: ['1', '2', '3'] }),
  })
  render(<UploadForm />)
  await checkFiles('plan.json', 'aid.json', 'picture.png', 'slides.json', 'notes.txt', 'copy.png')
  fireEvent.click(screen.getByRole('button', { name: 'Import 3 files' }))

  await screen.findByRole('heading', { name: 'Import report:' })
  expect(
    screen.getByText('Imported 1 lesson plan, 1 teacher aid and 1 presentation picture.'),
  ).toBeTruthy()
  const details = screen.getByText('View file details').closest('details')!
  expect(
    within(details)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(['plan.json', 'aid.json', 'picture.png'])
  for (const visible of [
    screen.getByText('plan.json has no teacher aids.'),
    screen.getByText('slides.json · Check this'),
    screen.getByText('notes.txt · Not recognised'),
    screen.getByText('Same picture as picture.png; uploaded once.'),
  ]) {
    expect(details.contains(visible)).toBe(false)
  }
  expect(screen.queryByText('Found 6 files:')).toBeNull()
})

// The receipt names the kind the way the Manage row does: "Supporting documents", singular for one.
it.each([1, 2])('names %i imported supporting document(s) on the receipt', async (count) => {
  const files: UploadRow[] = Array.from({ length: count }, (_, index) => ({
    id: String(index + 1),
    file: `support-${index + 1}.pdf`,
    kind: 'supporting-file',
    status: 'new',
    sentence: 'Add a supporting document.',
  }))
  const report: UploadReport = {
    rows: files,
    plans: [],
    missing: [],
    taxonomyDecided: true,
    checkToken: 'checked',
  }
  serve({
    check: () => Response.json(report),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => Response.json({ ...report, imported: files.map(({ id }) => id) }),
  })
  render(<UploadForm />)
  await checkFiles(...files.map(({ file }) => file))
  fireEvent.click(
    screen.getByRole('button', { name: `Import ${count} ${count === 1 ? 'file' : 'files'}` }),
  )

  await screen.findByRole('heading', { name: 'Import report:' })
  expect(
    screen.getByText(`Imported ${count} supporting ${count === 1 ? 'document' : 'documents'}.`),
  ).toBeTruthy()
})

it('starts a fresh check when the same file is chosen again after an import', async () => {
  const request = serve({
    check: () => Response.json(checkedPlan),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => Response.json({ ...checkedPlan, imported: ['1'] }),
  })
  render(<UploadForm />)
  await checkFiles('plan.json')
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
  await screen.findByRole('heading', { name: 'Import report:' })
  const files = screen.getByLabelText<HTMLInputElement>('Files')
  expect(files.value).toBe('')

  choose(files, 'plan.json')
  expect(screen.getByText('1 file selected.')).toBeTruthy()
  // The receipt stays until the next check starts.
  expect(screen.getByRole('heading', { name: 'Import report:' })).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Check files' }).disabled).toBe(
    false,
  )

  fireEvent.click(screen.getByRole('button', { name: 'Check files' }))
  await screen.findByRole('group', { name: 'Check the files' })
  expect(screen.queryByRole('heading', { name: 'Import report:' })).toBeNull()
  const checkForm = (request.mock.calls[3][1] as RequestInit).body as FormData
  expect(checkForm.get('action')).toBe('check')
  expect(checkForm.get('checkToken')).toBeNull()
})

it('keeps the selection and the error when an import fails, so the same import can be retried', async () => {
  let imports = 0
  serve({
    check: () => Response.json(checkedPlan),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => {
      imports += 1
      return imports === 1
        ? Response.json(
            { errors: [{ message: 'The import did not finish. Try again.' }] },
            { status: 500 },
          )
        : Response.json({ ...checkedPlan, imported: ['1'] })
    },
  })
  render(<UploadForm />)
  await checkFiles('plan.json')
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))

  expect((await screen.findByRole('alert')).textContent).toBe(
    'The import did not finish. Try again.',
  )
  expect(screen.getByLabelText<HTMLInputElement>('Files').value).toMatch(/plan\.json$/)
  expect(screen.getByText('1 file selected.')).toBeTruthy()
  expect(screen.getByRole('group', { name: 'Check the files' })).toBeTruthy()
  const retry = screen.getByRole<HTMLButtonElement>('button', { name: 'Import 1 file' })
  expect(retry.disabled).toBe(false)
  expect(screen.queryByText('Importing…')).toBeNull()

  fireEvent.click(retry)
  await screen.findByRole('heading', { name: 'Import report:' })
  expect(screen.getByLabelText<HTMLInputElement>('Files').value).toBe('')
  expect(imports).toBe(2)
})

it('shows Importing… on the button and a screen-reader status while the import is pending', async () => {
  const pending: { finish?: (response: Response) => void } = {}
  serve({
    check: () => Response.json(checkedPlan),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () =>
      new Promise<Response>((resolve) => {
        pending.finish = resolve
      }),
  })
  render(<UploadForm />)
  await checkFiles('plan.json')
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))

  await waitFor(() => expect(pending.finish).toBeDefined())
  const importing = screen.getByRole<HTMLButtonElement>('button', { name: 'Importing…' })
  expect(importing.disabled).toBe(true)
  expect(screen.queryByRole('button', { name: 'Import 1 file' })).toBeNull()
  expect(screen.getByText('Importing…', { selector: 'p' }).getAttribute('role')).toBe('status')
  expect(screen.queryByText('Please wait…')).toBeNull()

  pending.finish!(Response.json({ ...checkedPlan, imported: ['1'] }))
  await screen.findByRole('heading', { name: 'Import report:' })
  expect(screen.queryByText('Importing…')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Importing…' })).toBeNull()
})
