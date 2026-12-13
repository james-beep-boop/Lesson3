// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { UploadForm } from '@/app/(frontend)/ares-upload/UploadForm'
import type { UploadReport, UploadRow } from '@/ingest/aresUpload/types'
import { ARES_PART_BYTES, MAX_ARES_FILES } from '@/ingest/aresUpload/limits'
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

it('keeps rows that need a decision open at the top, folds the rest by kind, and clears the report on a new choice', async () => {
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
  const checkChoices = checked.getByRole('button', { name: 'Check these choices' })
  const replaceAll = checked.getByRole('checkbox', { name: 'Replace all 1 listed' })
  fireEvent.click(replaceAll)
  const password = checked.getByLabelText('Enter your current password to replace files')
  const importButton = checked.getByRole<HTMLButtonElement>('button', {
    name: 'Check these choices first',
  })
  expect(importButton.disabled).toBe(true)
  expect(checked.getByText('Found 13 files.')).toBeTruthy()

  const open = checked.getByRole('list', { name: 'Needs your attention' })
  expect(rowTexts(open)).toEqual([
    ['Replace the presentation.', 'Updates the current copy', 'slides.json'],
    ['Update the saved plan.', 'Updates the current copy', 'update.json'],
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

  const summary = checked.getByRole('list', { name: 'Files found' })
  expect(Array.from(summary.children).map(lineText)).toEqual([
    'Lesson plans: 1 new, 1 already here (no change), 1 older release, skipped',
    'Presentations: 1 new',
    'Teacher aids: 1 new',
    'Presentation pictures: 1 new',
    'Supporting documents: 1 new',
    '1 ID file was used to match the presentations to their lesson plans. The ID file is not kept.',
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

  const ordered = [open, summary, checkChoices, replaceAll, password, importButton]
  for (const [index, next] of ordered.slice(1).entries()) {
    expect(ordered[index].compareDocumentPosition(next)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  }
  const slideRow = within(open).getByText('slides.json').closest('li')!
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
          'These files are newer than this app. Ask your technician to update ARES Lesson Plans, then upload again. Technical details: set format 2, schema 9.0.0.',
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
  const summary = checked.getByRole('list', { name: 'Files found' })
  expect(Array.from(summary.children).map(lineText)).toEqual([
    '35 ID files were used to match the presentations to their lesson plans. The ID files are not kept.',
    '2 ID files had no presentation in this upload, so they were not used. They are not kept.',
  ])
  expect(summary.children[0].querySelectorAll('details li')).toHaveLength(35)
  expect(summary.children[1].querySelectorAll('details li')).toHaveLength(2)
  within(summary).getByText('The file is missing from the list in LESSONS.json.')
  expect(checked.queryByText(/presentation IDs/)).toBeNull()

  const refused = checked.getByRole('list', { name: 'Needs your attention' })
  within(refused).getByText(
    'These files are newer than this app. Ask your technician to update ARES Lesson Plans, then upload again.',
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

  const line = screen.getByText('Lesson plans: 1 added')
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

it('keeps problems open in a mixed result, folds the added files and counts them by kind', async () => {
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
  const open = screen.getByRole('list', { name: 'Needs your attention' })
  expect(rowTexts(open)).toEqual([
    ['Add a lesson plan.', 'Added', 'plan.json'],
    ['Check which lesson this presentation is for.', 'Needs your decision', 'slides.json'],
    ['Not a known ARES file.', 'Not a known file type', 'notes.txt'],
  ])
  within(open).getByText('plan.json has no teacher aids.')
  const summary = screen.getByRole('list', { name: 'Files found' })
  expect(Array.from(summary.children).map(lineText)).toEqual([
    'Teacher aids: 1 added',
    'Presentation pictures: 1 added, 1 read only (not kept)',
  ])
  const pictures = summary.children[1].querySelector('details')!
  expect(pictures.open).toBe(false)
  expect(rowTexts(pictures.querySelector('ul')!)).toEqual([
    ['Add a picture.', 'Added', 'picture.png'],
    [
      'Same picture as picture.png; uploaded once.',
      'Read only (not kept)',
      'other-sub-strand/art/picture.png',
    ],
  ])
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
  expect(screen.queryByText('Reviewing files…')).toBeNull()

  pending.finish!(Response.json({ ...checkedPlan, imported: ['1'] }))
  await screen.findByRole('heading', { name: 'Import report:' })
  expect(screen.queryByText('Importing…')).toBeNull()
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
  expect(
    screen.getByRole<HTMLInputElement>('radio', { name: 'Replace (start again at 1.0.0)' }).checked,
  ).toBe(true)
  expect(screen.getByText(details.replace)).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Add as a new version' }))
  expect(screen.getByText(details['add-version'])).toBeTruthy()
  expect(posted).toHaveLength(1)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Approve all 1 listed' }))
  fireEvent.change(screen.getByLabelText('Enter your current password to replace files'), {
    target: { value: 'current password' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))
  await screen.findByRole('heading', { name: 'Import report:' })
  expect(posted.map((form) => form.get('action'))).toEqual(['check', 'select', 'import'])
  for (const form of posted.slice(1)) {
    expect(form.get('checkToken')).toBe('add-checked')
    expect(JSON.parse(String(form.get('choices'))).planUpdate).toBe('add-version')
  }
  expect(posted[2].get('confirmToken')).toBe('confirmed')
})

it.each([
  {
    kinds: ['lesson-deck'] as const,
    legend: 'How should changed presentations be added?',
    replace:
      "The new presentation becomes version 1.0.0. The old Official is kept out of sight for a year. Saved versions stay, marked 'Based on an older presentation'.",
  },
  {
    kinds: ['lesson-plan', 'lesson-deck'] as const,
    legend: 'How should changed lesson plans and presentations be added?',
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
  fireEvent.click(screen.getByRole('checkbox', { name: `Replace all ${kinds.length} listed` }))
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
  fireEvent.click(screen.getByRole('checkbox', { name: 'Replace all 1 listed' }))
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
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 file' }))

  await screen.findByRole('heading', { name: 'Import report:' })
  const receipt = screen.getByText('Lesson plans: 1 added').parentElement!.querySelector('details')!
  expect(receipt.open).toBe(false)
  const open = screen.getByRole('list', { name: 'Needs your attention' })
  expect(rowTexts(open)).toEqual([
    ['Updated plan.', 'Not added', 'update.json'],
    ['Presentation.', 'Not added', '…/a/b/L1.spec.json'],
    ['Retiring plan.', 'Not added', 'retire.json'],
  ])
  const texts = Array.from(open.children).map((item) =>
    Array.from(item.querySelectorAll('p')).map((p) => p.textContent),
  )
  expect(texts).toEqual([
    ['Not added, because it was not ticked to replace the current copy.'],
    ['Not added, because it goes with update.json, which was not added.'],
    ['Not added, because the lesson retirement was not accepted.'],
  ])
  expect(screen.queryByText(/becomes the new Official|Added as the Official/)).toBeNull()
  for (const item of Array.from(open.children)) expect(item.className).toBe('')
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
