// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { UploadForm } from '@/app/(frontend)/ares-upload/UploadForm'
import type { UploadReport, UploadRow } from '@/ingest/aresUpload/types'
import { ARES_PART_BYTES, MAX_ARES_FILES } from '@/ingest/aresUpload/limits'
import { FOLDER_READ_FAILED } from '@/app/(frontend)/ares-upload/droppedFolder'
import { FetchBackedXhr } from '../helpers/fetchBackedXhr'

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

// The check that sends files goes by XMLHttpRequest; this one is served by the stubbed fetch.
beforeEach(() => {
  vi.stubGlobal('XMLHttpRequest', FetchBackedXhr)
})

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

// The status chip, the bold description and the grey short file name of each row in a list.
function rowTexts(list: HTMLElement) {
  return Array.from(list.children).map((item) => [
    item.querySelector('strong')?.textContent,
    item.querySelector('.ares-upload__status')?.textContent,
    item.querySelector('.ares-upload__file')?.textContent,
  ])
}

// A fold line's own text, without the rows behind its Show details.
const lineText = (item: Element) => item.firstChild?.textContent

it('puts every decision in one box at the top, problems below it, folds the rest by kind, and clears the report on a new choice', async () => {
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
        status: 'unchanged',
        sentence: 'Keep the saved plan.',
      },
      {
        id: '3',
        file: 'update.json',
        kind: 'lesson-plan',
        status: 'replace',
        sentence: 'Update the saved plan.',
      },
      { id: '8', file: 'notes.txt', status: 'unrecognised', sentence: '' },
      { id: '9', file: 'refused.pdf', kind: 'supporting-file', status: 'refused', sentence: '' },
      {
        id: '10',
        file: 'older.json',
        kind: 'lesson-plan',
        status: 'unchanged',
        olderRelease: true,
        sentence: '',
      },
      { id: '11', file: 'more-slides.json', kind: 'lesson-deck', status: 'new', sentence: '' },
      {
        id: '12',
        file: 'pkg.zip/pkg/presentations/Chemistry/SS2.1/L08.ids.json',
        kind: 'presentation-ids',
        status: 'info',
        sentence: 'ID file.',
      },
      {
        id: '13',
        file: 'pkg.zip/pkg/presentations/Chemistry/SS2.1/L08.spec.json',
        kind: 'lesson-deck',
        status: 'new',
        sentence: 'Presentation for Chemistry Grade 10 · 2.1 Acids, Lesson 8 (matched by title).',
        review: true,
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
  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))

  const checked = within(await screen.findByRole('group', { name: 'Check the files' }))
  const found = checked.getByText('Found 13 files.')
  const box = within(checked.getByRole('region', { name: 'Decide before importing' }))
  const question = box.getByRole('group', { name: '1 lesson plan has changed' })
  const update = within(question).getByRole('radio', { name: 'Update them' })
  // Nothing is picked at the start.
  expect(
    within(question)
      .getAllByRole<HTMLInputElement>('radio')
      .map(({ checked }) => checked),
  ).toEqual([false, false])
  const checkChoices = box.getByRole('button', { name: 'Check these choices' })
  fireEvent.click(update)
  const password = box.getByLabelText('Enter your current password to replace files')
  const importButton = box.getByRole<HTMLButtonElement>('button', {
    name: 'Check these choices first',
  })
  expect(importButton.disabled).toBe(true)
  expect(checked.queryByRole('checkbox', { name: /Replace all/ })).toBeNull()
  // The changed plan is behind the question's disclosure; the individual one has its own tick.
  expect(
    rowTexts(
      within(question).getByText('Show the 1 lesson plan').nextElementSibling as HTMLElement,
    ),
  ).toEqual([['Update the saved plan.', 'Updates the current copy', 'update.json']])
  const own = box.getByRole('list', { name: 'Choose for these files' })
  expect(rowTexts(own)).toEqual([
    ['Replace the presentation.', 'Updates the current copy', 'slides.json'],
  ])

  const open = checked.getByRole('list', { name: 'Needs your attention' })
  expect(rowTexts(open)).toEqual([
    ['', 'Not a known file type', 'notes.txt'],
    ['', "Can't be uploaded", 'refused.pdf'],
    [
      'Presentation for Chemistry Grade 10 · 2.1 Acids, Lesson 8 (matched by title).',
      'New',
      '…/Chemistry/SS2.1/L08.spec.json',
    ],
  ])
  // The short name keeps the last two folders; the full path is in its tooltip.
  expect(within(open).getByText('…/Chemistry/SS2.1/L08.spec.json').getAttribute('title')).toBe(
    'pkg.zip/pkg/presentations/Chemistry/SS2.1/L08.spec.json',
  )

  const summary = checked.getByRole('list', { name: 'Everything else' })
  expect(Array.from(summary.children).map(lineText)).toEqual([
    'Lesson plans: 1 new, 1 already here (no change), 1 older release, skipped',
    'Presentations: 1 new',
    'Teacher aids: 1 new',
    'Presentation pictures: 1 new',
    'Supporting documents: 1 new',
    'Checked 1 ID file against its presentation. ID files are only used for this check and are not kept.',
  ])
  // The folded rows wait behind Show details.
  const plans = summary.children[0].querySelector('details')!
  expect(plans.open).toBe(false)
  expect(within(plans).getByText('Show details').tagName).toBe('SUMMARY')
  expect(rowTexts(plans.querySelector('ul')!)).toEqual([
    ['Add a lesson plan.', 'New', 'plan.json'],
    ['Keep the saved plan.', 'Already here (no change)', 'same.json'],
    ['', 'Older release, skipped', 'older.json'],
  ])
  // A lesson plan names its format only because it is older than the newest.
  within(plans).getByText('This lesson plan uses an older format (1.1.0). It still works.')
  expect(checked.queryByText(/· format/)).toBeNull()
  const ids = summary.children[5].querySelector('details')!
  expect(rowTexts(ids.querySelector('ul')!)).toEqual([
    ['ID file.', 'Read only (not kept)', '…/Chemistry/SS2.1/L08.ids.json'],
  ])

  // Found, then every decision and the Import button, then the problems, then the rest.
  const ordered = [found, question, own, checkChoices, password, importButton, open, summary]
  for (const [index, next] of ordered.slice(1).entries()) {
    expect(ordered[index].compareDocumentPosition(next)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  }
  // Nothing to decide, and no button but Show details, below the box.
  for (const list of [open, summary]) {
    expect(within(list).queryAllByRole('button')).toEqual([])
    expect(within(list).queryAllByRole('checkbox')).toEqual([])
    expect(within(list).queryAllByRole('radio')).toEqual([])
    expect(within(list).queryAllByRole('combobox')).toEqual([])
  }
  const slideRow = within(own).getByText('slides.json').closest('li')!
  expect(slideRow.className).toBe('ares-upload__replace')
  within(slideRow).getByRole('checkbox', { name: 'Replace the presentation for slides.json' })

  choose(files, 'more.zip')
  expect(screen.queryByRole('group', { name: 'Check the files' })).toBeNull()
})

it('counts every ID file, used or not, and keeps a technical note behind Show details', async () => {
  const idFiles: UploadRow[] = Array.from({ length: 35 }, (_, index) => ({
    id: `id-${index}`,
    file: `pkg.zip/presentations/Biology/SS${index}/L01.ids.json`,
    kind: 'presentation-ids',
    status: 'info',
    sentence: 'ID file.',
    idFile: 'used',
    // A warning does not take an ID file out of the count.
    ...(index === 3 ? { warnings: ['The file is missing from the list in LESSONS.json.'] } : {}),
  }))
  const unused: UploadRow[] = ['a', 'b'].map((id) => ({
    id,
    file: `pkg.zip/extra/L0${id === 'a' ? 2 : 3}.ids.json`,
    kind: 'presentation-ids',
    status: 'info',
    sentence: 'ID file.',
    idFile: 'unused',
  }))
  const report: UploadReport = {
    rows: [
      ...idFiles,
      ...unused,
      {
        id: 'plan',
        file: 'pkg.zip/plan.json',
        kind: 'lesson-plan',
        status: 'refused',
        sentence: 'Lesson plan.',
        detail:
          'These files are newer than this app. Ask your technician to update Content Manager, then upload again. Technical details: set format 2, schema 9.0.0.',
      },
    ],
    plans: [],
    missing: [],
    taxonomyDecided: true,
    checkToken: 'checked',
  }
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(report)))
  render(<UploadForm />)
  choose(screen.getByLabelText<HTMLInputElement>('Files'), 'pkg.zip')
  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))

  const checked = within(await screen.findByRole('group', { name: 'Check the files' }))
  const summary = checked.getByRole('list', { name: 'Everything else' })
  expect(Array.from(summary.children).map(lineText)).toEqual([
    "Checked 35 ID files against their presentations. 2 ID files were not used, because their presentations are missing or couldn't be read. ID files are only used for this check and are not kept.",
  ])
  // The one line lists every ID file, used or not.
  expect(summary.children[0].querySelectorAll('details li')).toHaveLength(37)
  within(summary).getByText('The file is missing from the list in LESSONS.json.')
  expect(checked.queryByText(/presentation IDs/)).toBeNull()

  const refused = checked.getByRole('list', { name: 'Needs your attention' })
  within(refused).getByText(
    'These files are newer than this app. Ask your technician to update Content Manager, then upload again.',
  )
  const technical = within(refused).getByText('set format 2, schema 9.0.0.')
  expect(technical.closest('details')!.open).toBe(false)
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
  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))
  const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
  await screen.findByRole('button', { name: 'Choose what to do first' })
  expect(button('Choose what to do first').disabled).toBe(true)
  expect(
    screen.getByText('Choose what to do with the 1 changed presentation to continue.').className,
  ).toBe('ares-upload__replace')
  fireEvent.click(screen.getByRole('radio', { name: "Don't update these" }))
  expect(button('Nothing to import').disabled).toBe(true)
  expect(screen.queryByText(/to continue\.$/)).toBeNull()

  fireEvent.click(screen.getByRole('radio', { name: 'Update them' }))
  const password = screen.getByLabelText('Enter your current password to replace files')
  fireEvent.change(password, { target: { value: ' ' } })
  expect(button('Enter your password to import').disabled).toBe(true)
  fireEvent.change(password, { target: { value: 'password-for-test' } })
  expect(button('Import 1 file').disabled).toBe(false)

  fireEvent.change(screen.getByLabelText('Sub-strand'), { target: { value: '42' } })
  expect(button('Check these choices first').disabled).toBe(true)
})

// Serves each request by its form action, so one test can script the whole check-and-import flow.
// A GET asks for the ZIP checked or imported in the background (`status`).
function serve(handlers: Record<string, () => Response | Promise<Response>>) {
  const request = vi.fn(async (_url: string, init: RequestInit) => {
    const action = init.body ? ((init.body as FormData).get('action') as string) : 'status'
    return handlers[action]()
  })
  vi.stubGlobal('fetch', request)
  return request
}

async function checkFiles(...names: string[]) {
  choose(screen.getByLabelText<HTMLInputElement>('Files'), ...names)
  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))
  await screen.findByRole('group', { name: 'Check the files' })
}

it('keeps progress during a lost reply and reviews the ZIP after reconciling the offset', async () => {
  let finishStart!: (response: Response) => void
  let finishFirstPart!: (response: Response) => void
  let loseSecondReply!: (error: Error) => void
  let finishReview!: (response: Response) => void
  const offsets: number[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      if (!init.body) return finished(checkedPlan)
      const form = init.body as FormData
      const action = form.get('action')
      if (action === 'zip-status')
        return form.get('stagedZip') === 'staged'
          ? Response.json({ id: 'staged', received: 2 * ARES_PART_BYTES })
          : new Response(null, { status: 204 })
      if (action === 'start-zip') return new Promise<Response>((resolve) => (finishStart = resolve))
      if (action === 'zip-part') {
        const offset = Number(form.get('offset'))
        const repeated = offsets.includes(offset)
        offsets.push(offset)
        if (offset === 0) return new Promise<Response>((resolve) => (finishFirstPart = resolve))
        if (offset === ARES_PART_BYTES) {
          if (repeated) return new Response(null, { status: 409 })
          return new Promise<Response>((_resolve, reject) => (loseSecondReply = reject))
        }
        return Response.json({})
      }
      if (action === 'check') return new Promise<Response>((resolve) => (finishReview = resolve))
      throw new Error(`Unexpected action: ${String(action)}`)
    }),
  )
  render(<UploadForm />)
  const largeZip = new File([new Uint8Array(72 * 1024 * 1024)], 'lessons.zip')
  const transfer = new DataTransfer()
  transfer.items.add(largeZip)
  const input = screen.getByLabelText<HTMLInputElement>('Files')
  input.files = transfer.files
  fireEvent.change(input)
  const upload = screen.getByRole<HTMLButtonElement>('button', { name: 'Upload and review' })
  await waitFor(() => expect(upload.matches(':disabled')).toBe(false))
  fireEvent.click(upload)

  // Before the first progress event, the ZIP is still being sent and its percentage is unknown.
  expect(screen.getByText('Uploading… 0%')).toBeTruthy()
  expect(screen.queryByText('Reviewing files…')).toBeNull()
  // A phone that sleeps mid-upload stops it, so the line under the percentage asks to keep it awake.
  const keepOpen = 'Keep this page open and the screen on until it finishes.'
  expect(screen.getByText('Uploading… 0%').nextElementSibling?.textContent).toBe(keepOpen)
  await waitFor(() => expect(finishStart).toBeDefined())
  expect(screen.getByText('Uploading… 0%')).toBeTruthy()
  expect(screen.queryByText('Reviewing files…')).toBeNull()
  finishStart!(Response.json({ id: 'staged' }))
  await waitFor(() => expect(finishFirstPart).toBeDefined())
  finishFirstPart!(Response.json({}))
  await waitFor(() => expect(loseSecondReply).toBeDefined())
  expect(await screen.findByText('Uploading… 11%')).toBeTruthy()
  vi.useFakeTimers()
  try {
    await act(async () => loseSecondReply(new TypeError('Failed to fetch')))
    expect(screen.getByText('Uploading… 11%')).toBeTruthy()
    await act(async () => vi.advanceTimersByTimeAsync(2_000))
  } finally {
    vi.useRealTimers()
  }
  await waitFor(() => expect(finishReview).toBeDefined())
  expect(offsets).toEqual([
    0,
    ARES_PART_BYTES,
    ...Array.from({ length: 8 }, (_, i) => (i + 1) * ARES_PART_BYTES),
  ])
  expect(screen.getByText('Reviewing files…')).toBeTruthy()
  // The server is still working on the files, so the page still has to stay open.
  expect(screen.getByText(keepOpen)).toBeTruthy()
  finishReview!(queued())
  await screen.findByRole('group', { name: 'Check the files' })
  expect(screen.queryByText(keepOpen)).toBeNull()
})

// Keep the screen on while sending, reviewing and importing on a phone (#791).
it('asks to keep the page open while any upload is sent, checked or imported', async () => {
  const keepOpen = 'Keep this page open and the screen on until it finishes.'
  const pending: Record<string, (response: Response) => void> = {}
  const wait = (action: string) => new Promise<Response>((resolve) => (pending[action] = resolve))
  const requests = serve({
    check: () => wait('check'),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => wait('import'),
    'start-zip': () => Response.json({ id: 'staged' }),
    'zip-status': () => new Response(null, { status: 204 }),
    'zip-part': () => wait('zip-part'),
    'cancel-zip': () => Response.json({}),
    status: () =>
      pending.import
        ? finished({ ...checkedPlan, imported: ['1'] }, 'import')
        : finished(checkedPlan),
  })
  render(<UploadForm />)

  // A small file goes up in the check request itself.
  choose(screen.getByLabelText<HTMLInputElement>('Files'), 'plan.json')
  expect(screen.queryByText(keepOpen)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))
  await waitFor(() => expect(pending.check).toBeDefined())
  expect(screen.getByText(keepOpen)).toBeTruthy()
  pending.check(Response.json(checkedPlan))
  await screen.findByRole('group', { name: 'Check the files' })
  expect(screen.queryByText(keepOpen)).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
  await waitFor(() => expect(pending.import).toBeDefined())
  expect(screen.getByText(keepOpen)).toBeTruthy()
  pending.import(Response.json({ ...checkedPlan, imported: ['1'] }))
  await screen.findByText('Imported 1 lesson plan.')
  expect(screen.queryByText(keepOpen)).toBeNull()

  // A large ZIP is staged in parts for the check.
  const transfer = new DataTransfer()
  transfer.items.add(new File([new Uint8Array(65 * 1024 * 1024)], 'lessons.zip'))
  const input = screen.getByLabelText<HTMLInputElement>('Files')
  input.files = transfer.files
  fireEvent.change(input)
  delete pending.check
  delete pending.import
  const upload = screen.getByRole<HTMLButtonElement>('button', { name: 'Upload and review' })
  await waitFor(() => expect(upload.matches(':disabled')).toBe(false))
  fireEvent.click(upload)
  for (;;) {
    await waitFor(() => expect(pending['zip-part']).toBeDefined())
    const finishPart = pending['zip-part']
    delete pending['zip-part']
    finishPart(Response.json({}))
    await waitFor(() => expect(pending['zip-part'] ?? pending.check).toBeDefined())
    if (pending.check) break
  }
  // The server has the ZIP, so the page may close while the server checks it.
  pending.check(queued())
  await screen.findByRole('group', { name: 'Check the files' })

  requests.mockClear()
  delete pending.import
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
  await waitFor(() => expect(pending.import).toBeDefined())
  expect(screen.queryByText(/Uploading…/)).toBeNull()
  const forms = requests.mock.calls.flatMap(([, init]) =>
    init.body ? [init.body as FormData] : [],
  )
  expect(forms.map((form) => form.get('action'))).toEqual(['select', 'import'])
  for (const form of forms) {
    expect(form.get('uploadId')).toBe(checkedPlan.uploadId)
    expect(Array.from(form.values()).every((field) => typeof field === 'string')).toBe(true)
  }
  expect(screen.getByText(keepOpen)).toBeTruthy()
  pending.import(queued())
  await screen.findByRole('heading', { name: 'Import report:' })
  expect(screen.queryByText(keepOpen)).toBeNull()
})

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
  uploadId: 'kept-copy',
}

it('uses thousands separators in the folded groups and import receipt', async () => {
  const rows = Array.from({ length: 1_000 }, (_, index) => ({
    ...plan,
    id: String(index + 1),
    file: `plan-${index + 1}.json`,
  }))
  const report = { ...checkedPlan, rows }
  serve({
    check: () => Response.json(report),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => Response.json({ ...report, imported: rows.map(({ id }) => id) }),
  })
  render(<UploadForm />)
  await checkFiles('plans.zip')
  const groups = screen.getByRole('list', { name: 'Everything else' })
  expect(Array.from(groups.children).map(lineText)).toEqual(['Lesson plans: 1,000 new'])
  fireEvent.click(screen.getByRole('button', { name: 'Import 1000 files' }))
  expect(await screen.findByText('Imported 1,000 lesson plans.')).toBeTruthy()
})

// The step bar's ticked and current steps, read as a screen reader reads them.
function steps() {
  return Array.from(screen.getByRole('list', { name: 'Steps' }).children).map(
    (item) =>
      `${item.textContent!.replace(/^→/, '')}${item.getAttribute('aria-current') ? ' *' : ''}`,
  )
}

// A paragraph by its whole text, bold words included.
const paragraph = (text: string | RegExp) => (_: string, element: Element | null) =>
  element?.tagName === 'P' &&
  (typeof text === 'string' ? element.textContent === text : text.test(element.textContent!))

it('walks the step bar from Upload to Review to Import, with the line under it and the upload percentage (#983)', async () => {
  const pending: { check?: (response: Response) => void; import?: (response: Response) => void } =
    {}
  serve({
    check: () => new Promise<Response>((resolve) => (pending.check = resolve)),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => new Promise<Response>((resolve) => (pending.import = resolve)),
  })
  render(<UploadForm />)
  const nothingAdded = 'Nothing is added to the library until you press Import in step 3.'
  const readReport = 'Read the report below, answer any questions, then press Import at the bottom.'
  const slow = /^Large uploads take time\. .* That is normal: watch the counter\.$/
  expect(steps()).toEqual(['1Upload *', '2Review', '3Import'])
  expect(screen.getByText(paragraph(nothingAdded))).toBeTruthy()
  expect(screen.getByText(paragraph(slow)).className).toBe('ares-upload__notice')

  choose(screen.getByLabelText<HTMLInputElement>('Files'), 'plan.json', 'notes.pdf')
  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))
  // Loose files go in one request: its percentage shows while they are sent, then the review.
  expect(screen.getByText('Uploading… 0%')).toBeTruthy()
  await waitFor(() => expect(pending.check).toBeDefined())
  act(() => FetchBackedXhr.last!.progress(420, 1000))
  expect(screen.getByText('Uploading… 42%')).toBeTruthy()
  expect(screen.getByText('Uploading… 42%').previousElementSibling!.getAttribute('value')).toBe(
    '42',
  )
  expect(steps()).toEqual(['1Upload *', '2Review', '3Import'])
  expect(screen.getByText(paragraph(slow))).toBeTruthy()
  act(() => FetchBackedXhr.last!.progress(1000, 1000))
  expect(screen.getByText('Reviewing files…')).toBeTruthy()
  expect(screen.queryByText(/^Uploading…/)).toBeNull()
  expect(steps()).toEqual(['✓Upload (done)', '2Review *', '3Import'])

  pending.check!(Response.json(checkedPlan))
  await screen.findByRole('group', { name: 'Check the files' })
  expect(steps()).toEqual(['✓Upload (done)', '2Review *', '3Import'])
  expect(screen.getByText(paragraph(readReport))).toBeTruthy()
  expect(screen.queryByText(paragraph(nothingAdded))).toBeNull()
  expect(screen.queryByText(paragraph(slow))).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
  await waitFor(() => expect(pending.import).toBeDefined())
  expect(steps()).toEqual(['✓Upload (done)', '✓Review (done)', '3Import *'])
  expect(screen.queryByText(paragraph(readReport))).toBeNull()

  pending.import!(Response.json({ ...checkedPlan, imported: ['1'] }))
  await screen.findByRole('heading', { name: 'Import report:' })
  expect(steps()).toEqual(['✓Upload (done)', '✓Review (done)', '✓Import (done)'])
  expect(screen.queryByRole('listitem', { current: 'step' })).toBeNull()
  // Safari reads a list whose markers are hidden only with an explicit role.
  expect(screen.getByRole('list', { name: 'Steps' }).getAttribute('role')).toBe('list')

  // A new batch under the last receipt starts again at Upload; the receipt stays to read.
  choose(screen.getByLabelText<HTMLInputElement>('Files'), 'next.json')
  expect(steps()).toEqual(['1Upload *', '2Review', '3Import'])
  expect(screen.getByRole('heading', { name: 'Import report:' })).toBeTruthy()
  expect(screen.getByText(paragraph(nothingAdded))).toBeTruthy()
})

it('keeps the step bar on Import when an import fails, and back on Upload when an upload fails', async () => {
  serve({
    check: () => Response.json(checkedPlan),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () =>
      Response.json({ errors: [{ message: 'The import did not finish.' }] }, { status: 500 }),
  })
  render(<UploadForm />)
  await checkFiles('plan.json')
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
  await screen.findByRole('alert')
  expect(steps()).toEqual(['✓Upload (done)', '✓Review (done)', '3Import *'])

  serve({ check: () => Promise.reject(new TypeError('Failed to fetch')) })
  choose(screen.getByLabelText<HTMLInputElement>('Files'), 'plan.json')
  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))
  await screen.findByRole('alert')
  expect(steps()).toEqual(['1Upload *', '2Review', '3Import'])
})

it('keeps the step bar on Review when the server fails to check files it received', async () => {
  serve({
    check: () =>
      Response.json({ errors: [{ message: 'The check did not finish.' }] }, { status: 500 }),
  })
  render(<UploadForm />)
  choose(screen.getByLabelText<HTMLInputElement>('Files'), 'plan.json', 'notes.pdf')
  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))
  expect((await screen.findByRole('alert')).textContent).toBe('The check did not finish.')
  expect(steps()).toEqual(['✓Upload (done)', '2Review *', '3Import'])
})

// A ZIP sent in parts is checked and imported in the background. The page reads the result.
const queued = () => Response.json({ uploadId: checkedPlan.uploadId }, { status: 202 })
function finished(report: UploadReport, action: 'check' | 'import' = 'check') {
  return Response.json({
    uploadId: checkedPlan.uploadId,
    action,
    state: 'done',
    phase: action === 'check' ? 'checking' : 'importing',
    done: 1,
    total: 1,
    counting: 'lessons',
    waiting: false,
    report: { ...report, background: true },
    choices: { destinations: {}, replace: [], replaceAll: false },
  })
}

// A background job that stopped: the server had the ZIP, so it failed at its review or its import.
function failedJob(action: 'check' | 'import', report?: UploadReport) {
  return Response.json({
    uploadId: checkedPlan.uploadId,
    action,
    state: 'failed',
    phase: action === 'check' ? 'checking' : 'importing',
    done: 0,
    total: 1,
    counting: 'lessons',
    waiting: false,
    error: `The ${action} stopped.`,
    report: report && { ...report, background: true },
    choices: { destinations: {}, replace: [], replaceAll: false },
  })
}

it('keeps the step bar on Import when a background import fails and its check report comes back', async () => {
  let imported = false
  serve({
    status: () => (imported ? failedJob('import', checkedPlan) : finished(checkedPlan)),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => {
      imported = true
      return Response.json({ uploadId: checkedPlan.uploadId }, { status: 202 })
    },
  })
  render(<UploadForm earlierUpload />)
  fireEvent.click(await screen.findByRole('button', { name: 'Import 1 file' }))
  expect((await screen.findByRole('alert')).textContent).toBe('The import stopped.')
  expect(screen.getByRole('button', { name: 'Import 1 file' })).toBeTruthy()
  expect(steps()).toEqual(['✓Upload (done)', '✓Review (done)', '3Import *'])
})

it('keeps the step bar on Review when a background check fails', async () => {
  serve({ status: () => failedJob('check') })
  render(<UploadForm earlierUpload />)
  expect((await screen.findByRole('alert')).textContent).toBe('The check stopped.')
  expect(steps()).toEqual(['✓Upload (done)', '2Review *', '3Import'])
})

it.each(['select', 'import'])(
  'keeps the picked files when the copy expires at %s',
  async (action) => {
    const message = 'These files were checked more than an hour ago. Check them again.'
    const expired = () => Response.json({ errors: [{ message }] }, { status: 409 })
    const requests = serve({
      check: () => Response.json(checkedPlan),
      select: () =>
        action === 'select' ? expired() : Response.json({ confirmToken: 'confirmed' }),
      import: expired,
      cancel: () => new Response(null, { status: 204 }),
    })
    render(<UploadForm />)
    await checkFiles('plan.json')
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(screen.getByLabelText<HTMLInputElement>('Files').files?.[0].name).toBe('plan.json')
    fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))
    await screen.findByRole('group', { name: 'Check the files' })
    const form = requests.mock.lastCall?.[1].body as FormData
    expect(form.get('action')).toBe('check')
    expect((form.get('files') as File).name).toBe('plan.json')
  },
)

it.each(['Cancel', 'new files'])('discards the checked copy when choosing %s', async (action) => {
  const requests = serve({
    check: () => Response.json(checkedPlan),
    cancel: () => new Response(null, { status: 204 }),
  })
  render(<UploadForm />)
  await checkFiles('plan.json')
  if (action === 'Cancel') fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ }))
  else choose(screen.getByLabelText<HTMLInputElement>('Files'), 'other.json')
  const form = requests.mock.lastCall?.[1].body as FormData
  expect(form.get('action')).toBe('cancel')
  expect(form.get('uploadId')).toBe(checkedPlan.uploadId)
  expect(screen.queryByRole('group', { name: 'Check the files' })).toBeNull()
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Upload and review' }).disabled,
  ).toBe(action === 'Cancel')
})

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
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Upload and review' }).disabled,
  ).toBe(true)

  const line = screen.getByText('Added new: 1 lesson plan.')
  const details = line.parentElement!.querySelector('details')!
  expect(details.hasAttribute('open')).toBe(false)
  expect(within(details).getByText('Show details')).toBeTruthy()
  expect(rowTexts(details.querySelector('ul')!)).toEqual([
    ['Add a lesson plan.', 'Added', 'plan.json'],
  ])
})

// `ares.local` is plain http, so the wake lock is usually missing; a browser may also refuse it (#791).
describe.each([
  ['missing', () => undefined],
  [
    'refused',
    () => ({ request: vi.fn().mockRejectedValue(new DOMException('No', 'NotAllowedError')) }),
  ],
])('with the screen wake lock %s', (_, wakeLock) => {
  afterEach(() => {
    delete (navigator as { wakeLock?: unknown }).wakeLock
  })

  it('checks and imports the files as usual', async () => {
    Object.defineProperty(navigator, 'wakeLock', { value: wakeLock(), configurable: true })
    serve({
      check: () => Response.json(checkedPlan),
      select: () => Response.json({ confirmToken: 'confirmed' }),
      import: () => Response.json({ ...checkedPlan, imported: ['1'] }),
    })
    render(<UploadForm />)
    await checkFiles('plan.json')
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
    expect(await screen.findByText('Imported 1 lesson plan.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

it('keeps the screen on while checking and importing, and lets it sleep after each', async () => {
  const release = vi.fn().mockResolvedValue(undefined)
  const request = vi.fn().mockResolvedValue({ release })
  Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true })
  try {
    let finishImport!: (response: Response) => void
    serve({
      check: () => Response.json(checkedPlan),
      select: () => Response.json({ confirmToken: 'confirmed' }),
      import: () => new Promise<Response>((resolve) => (finishImport = resolve)),
    })
    render(<UploadForm />)
    await checkFiles('plan.json')
    expect(request).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(release).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
    await waitFor(() => expect(finishImport).toBeDefined())
    expect(request).toHaveBeenCalledTimes(2)
    expect(release).toHaveBeenCalledTimes(1)
    finishImport(Response.json({ ...checkedPlan, imported: ['1'] }))
    await screen.findByText('Imported 1 lesson plan.')
    expect(release).toHaveBeenCalledTimes(2)
  } finally {
    delete (navigator as { wakeLock?: unknown }).wakeLock
  }
})

it('gives the receipt one line per group, each with its files behind Show details', async () => {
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
  const receipt = screen.getByRole('list', { name: 'Import report' })
  expect(Array.from(receipt.children).map(lineText)).toEqual([
    'Added new: 1 lesson plan, 1 picture and 1 handout.',
    'Not imported: 1 presentation and 1 other file.',
    "Skipped 1 extra copy of a shared picture. Content Manager doesn't keep them.",
  ])
  const [added, missed] = Array.from(receipt.children).map((item) => item.querySelector('details')!)
  expect(added.open).toBe(false)
  expect(rowTexts(added.querySelector('ul')!)).toEqual([
    ['Add a lesson plan.', 'Added', 'plan.json'],
    ['Add teacher aids.', 'Added', 'aid.json'],
    ['Add a picture.', 'Added', 'picture.png'],
  ])
  within(added).getByText('plan.json has no teacher aids.')
  expect(rowTexts(missed.querySelector('ul')!)).toEqual([
    ['Check which lesson this presentation is for.', 'Needs your decision', 'slides.json'],
    ['Not a known ARES file.', 'Not a known file type', 'notes.txt'],
  ])
  expect(screen.queryByRole('list', { name: 'Needs your attention' })).toBeNull()
  expect(screen.queryByText(/^Found/)).toBeNull()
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
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Upload and review' }).disabled,
  ).toBe(false)

  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))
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

it('shows Importing… on the button and a visible status with a moving bar beside it while the import is pending', async () => {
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
  // The status sits right after the Import button, where the person is looking (#983), and its bar
  // moves without a percentage because one request can't count.
  const status = screen.getByText('Importing… This can take several minutes for many files.')
  expect(status.getAttribute('role')).toBe('status')
  expect(status.className).not.toContain('visually-hidden')
  const line = status.closest('.ares-upload__progress')!
  expect(line.previousElementSibling).toBe(importing)
  expect(line.querySelector('progress')!.hasAttribute('value')).toBe(false)
  expect(screen.getByText('Keep this page open and the screen on until it finishes.')).toBeTruthy()
  expect(screen.queryByText('Reviewing files…')).toBeNull()
  expect(screen.getByRole('listitem', { current: 'step' }).textContent).toContain('Import')

  pending.finish!(Response.json({ ...checkedPlan, imported: ['1'] }))
  await screen.findByRole('heading', { name: 'Import report:' })
  expect(screen.queryByText(/^Importing…/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Importing…' })).toBeNull()
})

it('updates the review immediately and sends the selected plan update token', async () => {
  const details = {
    replace: 'Replaces the Official with a new version 1.0.0.',
    'add-version': 'This becomes the new Official version (3.0.0). Earlier versions are kept.',
  }
  const report: UploadReport = {
    ...checkedPlan,
    rows: [
      {
        id: '1',
        file: 'plan.json',
        kind: 'lesson-plan',
        status: 'replace',
        sentence: 'Changed plan.',
        detail: details['add-version'],
        planUpdate: { nextVersion: '3.0.0', details },
      },
    ],
    checkToken: 'add-checked',
    planUpdateCheckTokens: { replace: 'replace-checked', 'add-version': 'add-checked' },
  }
  const posted: FormData[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, { body }: { body: FormData }) => {
      posted.push(body)
      if (body.get('action') === 'check') return Response.json(report)
      if (body.get('action') === 'select') return Response.json({ confirmToken: 'confirmed' })
      return Response.json({ ...report, imported: ['1'] })
    }),
  )
  render(<UploadForm />)
  await checkFiles('plan.json')
  // Nothing is picked at the start, and Import waits for an answer.
  expect(screen.getAllByRole<HTMLInputElement>('radio').map(({ checked }) => checked)).toEqual([
    false,
    false,
    false,
  ])
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Choose what to do first' }).disabled,
  ).toBe(true)
  fireEvent.click(screen.getByRole('radio', { name: 'Replace (start again at 1.0.0)' }))
  expect(screen.getByText(details.replace)).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Add as a new version' }))
  expect(screen.getByText(details['add-version'])).toBeTruthy()
  expect(posted).toHaveLength(1)
  fireEvent.change(screen.getByLabelText('Enter your current password to replace files'), {
    target: { value: 'current password' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
  await screen.findByRole('heading', { name: 'Import report:' })
  expect(posted.map((form) => form.get('action'))).toEqual(['check', 'select', 'import'])
  for (const form of posted.slice(1)) {
    expect(form.get('checkToken')).toBe('add-checked')
    expect(JSON.parse(String(form.get('choices')))).toMatchObject({
      planUpdate: 'add-version',
      replaceAll: true,
    })
  }
  expect(posted[2].get('confirmToken')).toBe('confirmed')
  // The receipt says what the answer did.
  expect(screen.getByText('Added 1 lesson plan as a new version.')).toBeTruthy()
})

it("sends Don't update these as no replacement, with the Add check token", async () => {
  const details = {
    replace: 'Replaces the Official with a new version 1.0.0.',
    'add-version': 'This becomes the new Official version (3.0.0). Earlier versions are kept.',
  }
  const report: UploadReport = {
    ...checkedPlan,
    rows: [
      {
        id: '1',
        file: 'slides/L01.spec.json',
        kind: 'lesson-deck',
        status: 'replace',
        sentence: 'Changed presentation.',
        detail: details['add-version'],
        planUpdate: { nextVersion: '3.0.0', details },
      },
      {
        id: '2',
        file: 'slides/L01.aids.json',
        kind: 'teacher-aids',
        status: 'new',
        sentence: 'Its handouts.',
        requires: ['1'],
      },
      {
        id: '3',
        file: 'slides/new.json',
        kind: 'lesson-plan',
        status: 'new',
        sentence: 'A new plan.',
      },
    ],
    checkToken: 'add-checked',
    planUpdateCheckTokens: { replace: 'replace-checked', 'add-version': 'add-checked' },
  }
  const posted: FormData[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, { body }: { body: FormData }) => {
      posted.push(body)
      if (body.get('action') === 'check') return Response.json(report)
      if (body.get('action') === 'select') return Response.json({ confirmToken: 'confirmed' })
      return Response.json({ ...report, imported: ['3'] })
    }),
  )
  render(<UploadForm />)
  await checkFiles('pkg.zip')
  const keep = screen.getByRole('radio', { name: "Don't update these" })
  expect(document.getElementById(keep.getAttribute('aria-describedby')!)!.textContent).toBe(
    'Keep the ones already on the site. Their 1 handout is not imported either.',
  )
  // The handout follows its presentation, so it is counted with it and not listed on its own.
  expect(screen.queryByRole('list', { name: 'Needs your attention' })).toBeNull()
  expect(screen.queryByText('Teacher aids: 1 new')).toBeNull()
  fireEvent.click(keep)
  expect(screen.queryByLabelText('Enter your current password to replace files')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
  await screen.findByRole('heading', { name: 'Import report:' })
  for (const form of posted.slice(1)) {
    expect(form.get('checkToken')).toBe('add-checked')
    expect(JSON.parse(String(form.get('choices'))).replaceAll).toBe(false)
  }
  expect(posted[2].get('password')).toBeNull()
  const receipt = screen.getByRole('list', { name: 'Import report' })
  expect(Array.from(receipt.children).map(lineText)).toEqual([
    'Not updated: 1 presentation. The ones already on the site were kept. Their 1 handout was not imported either.',
    'Added new: 1 lesson plan.',
  ])
})

// Review finding R2: a plan or presentation ticked on its own that takes over an Official still
// needs Replace or Add, whether or not other changed files have their own answer.
describe.each([
  {
    name: 'a lesson retirement',
    row: { kind: 'lesson-plan', retirement: true, file: 'retiring.json' } as const,
    legend: 'For each plan you tick below',
    tick: 'Accept the lesson retirement in retiring.json',
    receipt: 'Replaced 1 lesson plan.',
    together: false,
  },
  {
    name: 'a presentation placed by hand',
    row: { kind: 'lesson-deck', file: 'slides.json' } as const,
    legend: 'For each presentation you tick below',
    tick: 'Replace the presentation for slides.json',
    receipt: 'Replaced 1 presentation.',
    together: false,
  },
  {
    name: 'a lesson retirement beside changed presentations kept as they are',
    row: { kind: 'lesson-plan', retirement: true, file: 'retiring.json' } as const,
    legend: 'For each plan or presentation you tick below',
    tick: 'Accept the lesson retirement in retiring.json',
    receipt: 'Replaced 1 lesson plan.',
    together: true,
  },
])('Replace or Add for $name ticked on its own', ({ row, legend, tick, receipt, together }) => {
  const details = {
    replace: 'Replaces the Official (version 1.0.0) with a new version 1.0.0.',
    'add-version': 'This becomes the new Official version (2.0.0). Earlier versions are kept.',
  }
  const planUpdate = { nextVersion: '2.0.0', details }
  const report: UploadReport = {
    ...checkedPlan,
    rows: [
      {
        id: '1',
        status: 'replace',
        sentence: 'Changed on its own.',
        detail: details['add-version'],
        individual: true,
        planUpdate,
        ...row,
      },
      ...(together
        ? [
            {
              id: '2',
              file: 'L02.spec.json',
              kind: 'lesson-deck',
              status: 'replace',
              sentence: 'Changed presentation.',
              detail: details['add-version'],
              planUpdate,
            } as const,
          ]
        : []),
    ],
    checkToken: 'add-checked',
    planUpdateCheckTokens: { replace: 'replace-checked', 'add-version': 'add-checked' },
  }

  it('asks once a row is ticked, blocks Import until answered and sends the answer', async () => {
    const posted: FormData[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, { body }: { body: FormData }) => {
        posted.push(body)
        if (body.get('action') === 'check') return Response.json(report)
        if (body.get('action') === 'select') return Response.json({ confirmToken: 'confirmed' })
        return Response.json({ ...report, imported: ['1'] })
      }),
    )
    render(<UploadForm />)
    await checkFiles('pkg.zip')
    if (together) fireEvent.click(screen.getByRole('radio', { name: "Don't update these" }))
    const question = screen.getByRole('group', { name: legend })
    const radios = within(question).getAllByRole<HTMLInputElement>('radio')
    expect(radios.map(({ checked }) => checked)).toEqual([false, false])
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Nothing to import' }).disabled,
    ).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: tick }))
    const blocked = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Choose what to do first',
    })
    expect(blocked.disabled).toBe(true)
    expect(screen.getByText('Choose Replace or Add as a new version to continue.')).toBeTruthy()
    fireEvent.click(within(question).getByRole('radio', { name: 'Replace (start again at 1.0.0)' }))
    expect(screen.queryByText('Choose Replace or Add as a new version to continue.')).toBeNull()
    expect(screen.getAllByText(details.replace).length).toBeGreaterThan(0)
    fireEvent.change(screen.getByLabelText('Enter your current password to replace files'), {
      target: { value: 'current password' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
    await screen.findByRole('heading', { name: 'Import report:' })
    for (const form of posted.slice(1)) {
      expect(form.get('checkToken')).toBe('replace-checked')
      expect(JSON.parse(String(form.get('choices')))).toMatchObject({
        planUpdate: 'replace',
        replace: ['1'],
      })
    }
    const lines = screen.getByRole('list', { name: 'Import report' })
    expect(lineText(lines.children[0])?.startsWith(`${receipt} `)).toBe(true)
  })
})

// Review findings R4 and R7: a changed picture is updated, not replaced as a new version, and an
// older release is not counted as already here.
it('tells version changes, plain updates and older releases apart on the receipt', async () => {
  const details = {
    replace: 'Replaces the Official (version 1.0.0) with a new version 1.0.0.',
    'add-version': 'This becomes the new Official version (2.0.0). Earlier versions are kept.',
  }
  const report: UploadReport = {
    ...checkedPlan,
    rows: [
      {
        id: 'd1',
        file: 'L01.spec.json',
        kind: 'lesson-deck',
        status: 'replace',
        sentence: 'Changed presentation.',
        detail: details['add-version'],
        planUpdate: { nextVersion: '2.0.0', details },
      },
      {
        id: 'd2',
        file: 'L02.spec.json',
        kind: 'lesson-deck',
        status: 'replace',
        sentence: 'Changed presentation.',
        detail: details['add-version'],
        planUpdate: { nextVersion: '2.0.0', details },
      },
      { id: 'p1', file: 'a.png', kind: 'deck-art', status: 'replace', sentence: 'Picture.' },
      { id: 'p2', file: 'b.png', kind: 'deck-art', status: 'replace', sentence: 'Picture.' },
      {
        id: 'h1',
        file: 'L03.aids.json',
        kind: 'teacher-aids',
        status: 'replace',
        sentence: 'Aids.',
      },
      { id: 's1', file: 'same.json', kind: 'lesson-plan', status: 'unchanged', sentence: 'Same.' },
      {
        id: 'o1',
        file: 'older.json',
        kind: 'lesson-plan',
        status: 'unchanged',
        olderRelease: true,
        sentence: 'Older.',
      },
      {
        id: 'o2',
        file: 'older-too.json',
        kind: 'lesson-plan',
        status: 'unchanged',
        olderRelease: true,
        sentence: 'Older.',
      },
    ],
    checkToken: 'add-checked',
    planUpdateCheckTokens: { replace: 'replace-checked', 'add-version': 'add-checked' },
  }
  const imported = ['d1', 'd2', 'p1', 'p2', 'h1']
  serve({
    check: () => Response.json(report),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => Response.json({ ...report, imported }),
  })
  render(<UploadForm />)
  await checkFiles('pkg.zip')
  fireEvent.click(screen.getByRole('radio', { name: 'Replace (start again at 1.0.0)' }))
  fireEvent.change(screen.getByLabelText('Enter your current password to replace files'), {
    target: { value: 'current password' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Import 5 files' }))
  await screen.findByRole('heading', { name: 'Import report:' })
  const receipt = screen.getByRole('list', { name: 'Import report' })
  expect(Array.from(receipt.children).map(lineText)).toEqual([
    'Replaced 2 presentations. They start again at version 1.0.0. The old Officials are in Manage → Replaced plans and presentations.',
    'Updated 2 pictures and 1 handout.',
    'Already here with no change: 1 lesson plan.',
    'Not imported, because the site already has a newer release: 2 lesson plans.',
  ])
})

it.each([
  {
    kinds: ['lesson-deck'] as const,
    legend: '1 presentation has changed',
    replace:
      "The new presentation becomes version 1.0.0. The old Official is kept out of sight for a year. Saved versions stay, marked 'Based on an older presentation'.",
  },
  {
    kinds: ['lesson-plan', 'lesson-deck'] as const,
    legend: '2 lesson plans and presentations have changed',
    replace:
      "The new plan or presentation becomes version 1.0.0. The old Official is kept out of sight for a year. Saved versions stay, marked 'Based on an older plan' or 'Based on an older presentation'.",
  },
])('names presentations in the one update choice ($legend)', async ({ kinds, legend, replace }) => {
  const details = {
    replace: 'Replaces the Official (version 1.0.0) with a new version 1.0.0.',
    'add-version': 'This becomes the new Official version (2.0.0). Earlier versions are kept.',
  }
  const report: UploadReport = {
    ...checkedPlan,
    rows: kinds.map((kind, index) => ({
      id: String(index + 1),
      file: `${kind}.json`,
      kind,
      status: 'replace',
      sentence: `Changed ${kind}.`,
      detail: details.replace,
      planUpdate: { nextVersion: '2.0.0', details },
    })),
    checkToken: 'replace-checked',
    planUpdateCheckTokens: { replace: 'replace-checked', 'add-version': 'add-checked' },
  }
  serve({ check: () => Response.json(report) })
  render(<UploadForm />)
  await checkFiles('upload.zip')
  const group = screen.getByRole('group', { name: legend })
  expect(group.textContent).toContain(replace)
  expect(group.textContent).toContain('The new ')
  screen.getByText(
    `Choose what to do with the ${kinds.length} changed ${kinds.length === 1 ? 'presentation' : 'lesson plans and presentations'} to continue.`,
  )
  fireEvent.click(within(group).getByRole('radio', { name: 'Replace (start again at 1.0.0)' }))
  // A replaced plan or presentation is kept out of sight, not deleted: no Recently deleted note.
  expect(screen.queryByText(/Recently deleted/)).toBeNull()
  expect(screen.getByLabelText('Enter your current password to replace files')).toBeTruthy()
})

it('still notes Recently deleted for an older presentation picture an upload replaces', async () => {
  const report: UploadReport = {
    ...checkedPlan,
    rows: [
      {
        id: '1',
        file: 'art/picture.png',
        kind: 'deck-art',
        status: 'replace',
        sentence: 'Picture used in Lesson 1.',
        detail: 'Deletes 1 older copy of this picture.',
      },
    ],
  }
  serve({ check: () => Response.json(report) })
  render(<UploadForm />)
  await checkFiles('upload.zip')
  expect(screen.queryByRole('radio', { name: 'Replace (start again at 1.0.0)' })).toBeNull()
  screen.getByRole('group', { name: '1 picture has changed' })
  fireEvent.click(screen.getByRole('radio', { name: 'Update them' }))
  expect(screen.getByText(/Recently deleted/)).toBeTruthy()
})

it('says why a file was not added, and starts the receipt with closed details', async () => {
  const rows: UploadRow[] = [
    { id: '1', file: 'new.json', kind: 'lesson-plan', status: 'new', sentence: 'New plan.' },
    {
      id: '2',
      file: 'update.json',
      kind: 'lesson-plan',
      status: 'replace',
      sentence: 'Updated plan.',
      detail: 'This becomes the new Official version (2.0.0). Earlier versions are kept.',
    },
    {
      id: '3',
      file: 'pkg/a/b/L1.spec.json',
      kind: 'lesson-deck',
      status: 'new',
      sentence: 'Presentation.',
      detail: 'Added as the Official presentation.',
      requires: ['2'],
    },
    {
      id: '4',
      file: 'retire.json',
      kind: 'lesson-plan',
      status: 'replace',
      sentence: 'Retiring plan.',
      individual: true,
      retirement: true,
    },
  ]
  const report: UploadReport = {
    rows,
    plans: [],
    missing: [],
    taxonomyDecided: true,
    checkToken: 'checked',
  }
  serve({
    check: () => Response.json(report),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => Response.json({ ...report, imported: ['1'] }),
  })
  render(<UploadForm />)
  await checkFiles('pkg.zip')
  // Opened during the check, the lesson plans line must start closed again on the receipt.
  const checking = screen.getByText('Lesson plans: 1 new').parentElement!.querySelector('details')!
  fireEvent.click(within(checking).getByText('Show details'))
  checking.open = true
  fireEvent.click(screen.getByRole('radio', { name: "Don't update these" }))
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))

  await screen.findByRole('heading', { name: 'Import report:' })
  const receipt = screen.getByRole('list', { name: 'Import report' })
  expect(Array.from(receipt.children).map(lineText)).toEqual([
    'Not updated: 1 lesson plan. The ones already on the site were kept. Their 1 presentation was not imported either.',
    'Added new: 1 lesson plan.',
    'Not imported: 1 lesson plan.',
  ])
  for (const details of Array.from(receipt.querySelectorAll('details')))
    expect(details.open).toBe(false)
  const notAdded = Array.from(receipt.querySelectorAll('details li')).filter((item) =>
    item.textContent?.includes('Not added'),
  )
  expect(
    notAdded.map((item) => [
      item.querySelector('strong')?.textContent,
      item.querySelector('.ares-upload__status')?.textContent,
      item.querySelector('.ares-upload__file')?.textContent,
    ]),
  ).toEqual([
    ['Updated plan.', 'Not added', 'update.json'],
    ['Presentation.', 'Not added', '…/a/b/L1.spec.json'],
    ['Retiring plan.', 'Not added', 'retire.json'],
  ])
  expect(
    notAdded.map((item) => Array.from(item.querySelectorAll('p')).map((p) => p.textContent)),
  ).toEqual([
    ['Not added, because you chose to keep the copy already here.'],
    ['Not added, because it goes with update.json, which was not added.'],
    ['Not added, because the lesson retirement was not accepted.'],
  ])
  expect(screen.queryByText(/becomes the new Official|Added as the Official/)).toBeNull()
  for (const item of notAdded) expect(item.className).toBe('')
})

it('shows a background import after the page reopens, then its receipt', async () => {
  let imported = false
  const running = {
    uploadId: checkedPlan.uploadId,
    action: 'import',
    state: 'running',
    phase: 'importing',
    done: 120,
    total: 728,
    counting: 'lessons',
    waiting: false,
  }
  const requests = serve({
    status: () =>
      imported ? finished({ ...checkedPlan, imported: ['1'] }, 'import') : Response.json(running),
  })
  render(<UploadForm earlierUpload />)
  expect(await screen.findByText('Importing… 120 of 728 lessons')).toBeTruthy()
  // The count fills the bar above it.
  const bar = screen.getByText('Importing… 120 of 728 lessons').previousElementSibling!
  expect(Number(bar.getAttribute('value'))).toBeCloseTo((120 / 728) * 100)
  expect(
    screen.getByText(
      'You can close this page. The import carries on, and this page shows it when you come back.',
    ),
  ).toBeTruthy()
  imported = true
  expect(await screen.findByText('Imported 1 lesson plan.', {}, { timeout: 5_000 })).toBeTruthy()
  expect(screen.queryByText(/carries on/)).toBeNull()
  // The page finds the upload, then follows it by its ID. It sends nothing.
  const urls = requests.mock.calls.map(([url, init]) => (init.body ? 'POST' : url))
  expect(urls[0]).toBe('/api/ares-upload')
  expect(new Set(urls.slice(1))).toEqual(new Set(['/api/ares-upload?uploadId=kept-copy']))
})

it('waits for another upload, then checks new choices on the server without the ZIP', async () => {
  const missing = { subject: 'Biology', grade: 9, similarTo: [], newSubject: true, files: ['1'] }
  let status: Response | (() => Response) = () =>
    finished({ ...checkedPlan, missing: [missing], taxonomyDecided: false })
  const requests = serve({
    status: () => (typeof status === 'function' ? status() : status),
    check: queued,
  })
  render(<UploadForm earlierUpload />)
  await screen.findByRole('group', { name: 'Check the files' })
  expect(
    screen.getByRole<HTMLInputElement>('checkbox', { name: 'Create Biology Grade 9' }).checked,
  ).toBe(true)
  status = () =>
    Response.json({
      uploadId: checkedPlan.uploadId,
      action: 'check',
      state: 'queued',
      phase: 'reading',
      done: 0,
      total: 0,
      counting: 'files',
      waiting: true,
    })
  fireEvent.click(screen.getByRole('button', { name: 'Check these choices' }))
  expect(await screen.findByText('Waiting for another upload to finish…')).toBeTruthy()
  const form = requests.mock.calls.find(([, init]) => init.body)![1].body as FormData
  expect(form.get('action')).toBe('check')
  expect(form.get('background')).toBe('1')
  expect(form.get('uploadId')).toBe(checkedPlan.uploadId)
  expect(form.has('files')).toBe(false)
  expect(JSON.parse(String(form.get('choices'))).taxonomy).toEqual([
    { subject: 'Biology', grade: 9 },
  ])
  status = () => finished(checkedPlan)
  expect(
    await screen.findByRole('button', { name: 'Import 1 file' }, { timeout: 5_000 }),
  ).toBeTruthy()
})

// Issue 908: a whole-grade package with every kind of problem. Each kind is one group with one
// recommended action, every decision sits in one box at the top, and a file that only follows a
// presentation is counted with it, never listed on its own.
describe('a package with every kind of problem', () => {
  const deck = (id: string, extra: Partial<UploadRow>): UploadRow => ({
    id,
    file: `pkg.zip/${id}.spec.json`,
    kind: 'lesson-deck',
    status: 'new',
    sentence: `Presentation ${id}.`,
    ...extra,
  })
  const picture = (id: string, extra: Partial<UploadRow>): UploadRow => ({
    id,
    file: `pkg.zip/art/${id}.png`,
    kind: 'deck-art',
    status: 'new',
    sentence: `Picture ${id}.`,
    ...extra,
  })
  const handout = (id: string, extra: Partial<UploadRow>): UploadRow => ({
    id,
    file: `pkg.zip/${id}.aids.json`,
    kind: 'teacher-aids',
    status: 'new',
    sentence: `Handout ${id}.`,
    ...extra,
  })
  const details = {
    replace: 'Replaces the Official (version 1.0.0) with a new version 1.0.0.',
    'add-version': 'This becomes the new Official version (2.0.0). Earlier versions are kept.',
  }
  const changed = ['d1', 'd2', 'd3'].flatMap((id) => [
    deck(id, {
      status: 'replace',
      detail: details['add-version'],
      planUpdate: { nextVersion: '2.0.0', details },
    }),
    picture(`${id}-a`, { requires: [id] }),
    picture(`${id}-b`, { requires: [id] }),
    handout(`${id}-h`, { requires: [id] }),
  ])
  const waitFor = (substrand: string) => ({
    status: 'check' as const,
    detail: "Its lesson isn't in this app yet.",
    waitingForPlan: substrand,
  })
  const waiting = [
    deck('w1', waitFor('Biology 1.1 Introduction to Biology')),
    deck('w2', waitFor('Biology 1.1 Introduction to Biology')),
    deck('w3', waitFor('Physics 1.1 Measurement')),
    handout('w1-h', {
      status: 'check',
      detail: 'Decide on its presentation first.',
      follows: 'w1',
    }),
    picture('w1-a', {
      status: 'check',
      detail: 'Decide on its presentation first.',
      follows: 'w1',
    }),
    picture('w1-b', {
      status: 'check',
      detail: 'Decide on its presentation first.',
      follows: 'w1',
    }),
    picture('w3-a', {
      status: 'check',
      detail: 'Decide on its presentation first.',
      follows: 'w3',
    }),
  ]
  const unreadable: UploadRow[] = [
    deck('u1', {
      kind: undefined,
      status: 'refused',
      sentence: "This file couldn't be read.",
      unreadable: 'Biology 1.2 Cell Division, Lesson 9',
      companionKey: 'u1',
    }),
    deck('u2', {
      kind: undefined,
      status: 'refused',
      sentence: "This file couldn't be read.",
      unreadable: 'Essential Mathematics 2.3 Fractions, Lesson 5',
      companionKey: 'u2',
    }),
    handout('u1-h', { status: 'check', companionKey: 'u1' }),
    handout('u2-h', { status: 'check', companionKey: 'u2' }),
    picture('lonely', { status: 'check', orphan: true }),
  ]
  const quiet: UploadRow[] = [
    ...['1', '2', '3', '4'].map((n): UploadRow => ({
      id: `log-${n}`,
      file: `pkg.zip/L0${n}.buildlog.json`,
      status: 'info',
      sentence: 'Build log.',
      skipped: 'build-log',
    })),
    ...(['used', 'used', 'unused'] as const).map((idFile, n): UploadRow => ({
      id: `ids-${n}`,
      file: `pkg.zip/L0${n}.ids.json`,
      kind: 'presentation-ids',
      status: 'info',
      sentence: 'ID file.',
      idFile,
    })),
    deck('n1', {}),
    {
      id: 'p1',
      file: 'pkg.zip/plan.json',
      kind: 'lesson-plan',
      status: 'unchanged',
      sentence: 'Plan.',
    },
  ]
  const report: UploadReport = {
    rows: [...changed, ...waiting, ...unreadable, ...quiet],
    plans: [],
    missing: [],
    taxonomyDecided: true,
    checkToken: 'add-checked',
    planUpdateCheckTokens: { replace: 'replace-checked', 'add-version': 'add-checked' },
    systemJunkSkipped: 5,
  }
  const followers = [
    ...changed.filter(({ kind }) => kind !== 'lesson-deck'),
    ...waiting.slice(3),
    ...unreadable.slice(2),
  ].map(({ file }) => file)

  it('groups the review and puts every decision above the lists', async () => {
    serve({ check: () => Response.json(report) })
    render(<UploadForm />)
    await checkFiles('pkg.zip')
    const checked = within(screen.getByRole('group', { name: 'Check the files' }))
    checked.getByText(`Found ${report.rows.length} files.`)

    const box = within(checked.getByRole('region', { name: 'Decide before importing' }))
    const question = within(box.getByRole('group', { name: '3 presentations have changed' }))
    expect(
      question
        .getAllByRole<HTMLInputElement>('radio')
        .map(({ checked, labels }) => [labels![0].textContent, checked]),
    ).toEqual([
      ['Replace (start again at 1.0.0)', false],
      ['Add as a new version', false],
      ["Don't update these", false],
    ])
    question.getByText(
      'Keep the ones already on the site. Their 6 pictures and 3 handouts are not imported either.',
    )
    expect(
      rowTexts(question.getByText('Show the 3 presentations').nextElementSibling as HTMLElement),
    ).toEqual(
      ['d1', 'd2', 'd3'].map((id) => [
        `Presentation ${id}.`,
        'Updates the current copy',
        `pkg.zip/${id}.spec.json`,
      ]),
    )
    box.getByText('Choose what to do with the 3 changed presentations to continue.')
    const importButton = box.getByRole<HTMLButtonElement>('button', {
      name: 'Choose what to do first',
    })
    expect(importButton.disabled).toBe(true)

    const problems = checked.getByRole('list', { name: 'Not imported' })
    const [waitingLine, unreadableLine] = Array.from(problems.children) as HTMLElement[]
    expect(
      Array.from(waitingLine.children)
        .filter((child) => child.tagName === 'P')
        .map((p) => p.textContent),
    ).toEqual([
      '3 presentations are waiting for their lesson plans',
      'Biology 1.1 Introduction to Biology (2), Physics 1.1 Measurement (1).',
      'Their 3 pictures and 1 handout wait with them.',
      'What to do: upload the lesson plans for these 2 sub-strands, then upload this ZIP again. Only these will be added; everything else shows as already here.',
    ])
    expect(
      Array.from(unreadableLine.children)
        .filter((child) => child.tagName === 'P')
        .map((p) => p.textContent),
    ).toEqual([
      "2 presentations couldn't be read: Biology 1.2 Cell Division, Lesson 9; Essential Mathematics 2.3 Fractions, Lesson 5.",
      'Their 1 picture and 2 handouts are not imported either.',
      'What to do: ask Mark for corrected files.',
    ])
    expect(
      within(unreadableLine).getByText('Show the 5 files').parentElement!.querySelectorAll('li'),
    ).toHaveLength(5)
    // Nothing else needs attention, so there is no list of single problems.
    expect(checked.queryByRole('list', { name: 'Needs your attention' })).toBeNull()

    const rest = checked.getByRole('list', { name: 'Everything else' })
    expect(Array.from(rest.children).map(lineText)).toEqual([
      'Lesson plans: 1 already here (no change)',
      'Presentations: 1 new',
      "Checked 2 ID files against their presentations. 1 ID file was not used, because its presentation is missing or couldn't be read. ID files are only used for this check and are not kept.",
      "Skipped 4 build logs. Content Manager doesn't need them.",
      'Skipped 5 hidden Mac system files. This is normal when a folder is zipped on a Mac.',
    ])
    // A follow-only file is never listed on its own: only inside its group's disclosure.
    for (const file of followers) {
      const items = checked.queryAllByTitle(file).map((item) => item.closest('details'))
      expect(items.every(Boolean), file).toBe(true)
      expect(within(rest).queryByTitle(file)).toBeNull()
    }
    // Every decision and the Import button come before the lists; none come after.
    expect(importButton.compareDocumentPosition(problems)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    for (const list of [problems, rest]) {
      expect(within(list).queryAllByRole('button')).toEqual([])
      expect(within(list).queryAllByRole('radio')).toEqual([])
      expect(within(list).queryAllByRole('checkbox')).toEqual([])
    }

    // An answer opens the import.
    fireEvent.click(question.getByRole('radio', { name: 'Replace (start again at 1.0.0)' }))
    expect(checked.queryByText(/to continue\.$/)).toBeNull()
    fireEvent.change(box.getByLabelText('Enter your current password to replace files'), {
      target: { value: 'current password' },
    })
    // Three presentations, their nine files and the new presentation.
    expect(box.getByRole<HTMLButtonElement>('button', { name: 'Import 13 files' }).disabled).toBe(
      false,
    )
  })

  it('gives the import report the same groups', async () => {
    const imported = [...changed.map(({ id }) => id), 'n1']
    serve({
      check: () => Response.json(report),
      select: () => Response.json({ confirmToken: 'confirmed' }),
      import: () => Response.json({ ...report, imported }),
    })
    render(<UploadForm />)
    await checkFiles('pkg.zip')
    fireEvent.click(screen.getByRole('radio', { name: 'Replace (start again at 1.0.0)' }))
    fireEvent.change(screen.getByLabelText('Enter your current password to replace files'), {
      target: { value: 'current password' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Import 13 files' }))
    const receipt = await screen.findByRole('list', { name: 'Import report' })
    expect(Array.from(receipt.children).map(lineText)).toEqual([
      'Replaced 3 presentations. They start again at version 1.0.0. The old Officials are in Manage → Replaced plans and presentations. Their 6 pictures and 3 handouts came with them.',
      'Added new: 1 presentation.',
      'Not imported: 3 presentations are waiting for their lesson plans (Biology 1.1 Introduction to Biology (2), Physics 1.1 Measurement (1)). Their 3 pictures and 1 handout were not imported either. Upload the lesson plans, then upload the same files again.',
      "Not imported: 2 presentations couldn't be read (Biology 1.2 Cell Division, Lesson 9; Essential Mathematics 2.3 Fractions, Lesson 5). Their 1 picture and 2 handouts were not imported either. Ask Mark for corrected files.",
      'Already here with no change: 1 lesson plan.',
      "Checked 2 ID files against their presentations. 1 ID file was not used, because its presentation is missing or couldn't be read. ID files are only used for this check and are not kept.",
      "Skipped 4 build logs and 5 hidden Mac system files. Content Manager doesn't keep them.",
    ])
    for (const line of Array.from(receipt.children)) {
      const details = line.querySelector('details')
      if (line.textContent?.includes('Mac') && !line.textContent.includes('build logs')) continue
      expect(details?.open).toBe(false)
      expect(within(details!).getByText('Show details').tagName).toBe('SUMMARY')
    }
  })
})

it('counts the files that follow a presentation listed on its own on its row', async () => {
  const report: UploadReport = {
    rows: [
      {
        id: '1',
        file: 'pkg/L01.spec.json',
        kind: 'lesson-deck',
        status: 'check',
        sentence: 'Presentation.',
        detail: 'Two presentations in this upload have the same lesson ID. Keep one.',
      },
      {
        id: '2',
        file: 'pkg/art/one.png',
        kind: 'deck-art',
        status: 'check',
        sentence: 'Presentation picture.',
        follows: '1',
      },
      {
        id: '3',
        file: 'pkg/art/two.png',
        kind: 'deck-art',
        status: 'check',
        sentence: 'Presentation picture.',
        follows: '1',
      },
      {
        id: '4',
        file: 'pkg/L01.aids.json',
        kind: 'teacher-aids',
        status: 'check',
        sentence: 'Teacher handouts and notes.',
        follows: '1',
      },
    ],
    plans: [],
    missing: [],
    taxonomyDecided: true,
    checkToken: 'checked',
  }
  serve({ check: () => Response.json(report) })
  render(<UploadForm />)
  await checkFiles('pkg.zip')
  const open = screen.getByRole('list', { name: 'Needs your attention' })
  expect(rowTexts(open)).toEqual([['Presentation.', 'Needs your decision', 'pkg/L01.spec.json']])
  within(open).getByText('2 pictures and 1 handout go with this presentation.')
  expect(screen.queryByTitle('pkg/art/one.png')).toBeNull()
  expect(screen.queryByRole('list', { name: 'Everything else' })).toBeNull()
})

it('says how files were placed, marks the ones placed by name, and asks about an older document', async () => {
  const document = (id: string, fields: Partial<UploadRow>): UploadRow => ({
    id,
    file: `${id}.pdf`,
    kind: 'supporting-file',
    status: 'new',
    sentence: `Quick Check ${id}.`,
    ...fields,
  })
  const report: UploadReport = {
    ...checkedPlan,
    rows: [
      document('by-id', { placedBy: 'id' }),
      document('by-name', { placedBy: 'file name' }),
      document('by-list', { placedBy: 'quiz list' }),
      document('deck', { kind: 'lesson-deck', placedBy: 'title' }),
      document('older', {
        placedBy: 'id',
        status: 'replace',
        individual: true,
        olderRelease: true,
        detail: 'This file is from an older ARES release.',
      }),
    ],
  }
  serve({
    check: () => Response.json(report),
    select: () => Response.json({ confirmToken: 'confirmed' }),
    import: () => Response.json({ ...report, imported: ['by-id', 'by-name', 'by-list', 'deck'] }),
  })
  render(<UploadForm />)
  await checkFiles('pkg.zip')
  screen.getByText(
    'Placed by document or lesson ID: 2 files. Placed by file name, quiz list or title: 3 files.',
  )
  expect(screen.getAllByText(/^Placed by its/).map(({ textContent }) => textContent)).toEqual(
    expect.arrayContaining([
      'Placed by its file name, not by an ARES ID.',
      'Placed by its quiz list, not by an ARES ID.',
      'Placed by its title, not by an ARES ID.',
    ]),
  )
  expect(screen.getAllByText(/^Placed by its/)).toHaveLength(3)

  // The stored copy stays unless this is ticked, and ticking it asks for the password.
  screen.getByText('From an older release')
  const tick = screen.getByRole<HTMLInputElement>('checkbox', {
    name: 'Replace the copy here with older.pdf',
  })
  expect(tick.checked).toBe(false)
  expect(screen.queryByLabelText('Enter your current password to replace files')).toBeNull()
  fireEvent.click(tick)
  screen.getByLabelText('Enter your current password to replace files')
  fireEvent.click(tick)
  fireEvent.click(screen.getByRole('button', { name: 'Import 4 files' }))
  await screen.findByRole('heading', { name: 'Import report:' })
  const receipt = screen.getByRole('list', { name: 'Import report' })
  expect(Array.from(receipt.children).map(lineText)).toContain(
    'Not imported, because the site already has a newer release: 1 other file.',
  )
})
