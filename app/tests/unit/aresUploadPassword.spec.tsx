// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { UploadForm } from '@/app/(frontend)/ares-upload/UploadForm'
import type { UploadReport, UploadRow } from '@/ingest/aresUpload/types'
import { WRONG_PASSWORD_MESSAGE } from '@/lib/wireError'
import { FetchBackedXhr } from '../helpers/fetchBackedXhr'

// Every report row shows its short file name, so the calls count how often rows are rendered.
const shortFileName = vi.hoisted(() => ({ calls: 0 }))
vi.mock('@/ingest/aresUpload/types', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/ingest/aresUpload/types')>()
  return {
    ...original,
    shortFileName: (file: string) => {
      shortFileName.calls += 1
      return original.shortFileName(file)
    },
  }
})

// The check that sends files goes by XMLHttpRequest; this one is served by the stubbed fetch.
beforeEach(() => {
  vi.stubGlobal('XMLHttpRequest', FetchBackedXhr)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const LABEL = 'Enter your current password to replace files'

// The large report for #888 has replacements and a mix of open and folded rows.
function uploadReport(rowCount: number): UploadReport {
  const rows: UploadRow[] = Array.from({ length: rowCount }, (_, index) => ({
    id: String(index),
    file: `pkg.zip/plans/Biology/SS${index}/plan-${index}.json`,
    kind: 'lesson-plan',
    status: index % 130 === 0 ? 'replace' : index % 7 === 0 ? 'unchanged' : 'new',
    sentence: `Lesson plan ${index}.`,
    ...(index % 50 === 1 ? { warnings: ['A warning keeps this row open.'] } : {}),
    ...(index % 11 === 2 ? { requires: [String(index - 1)] } : {}),
  }))
  return { rows, plans: [], missing: [], taxonomyDecided: true, checkToken: 'checked' }
}

const decisions = () => within(screen.getByRole('region', { name: 'Decide before importing' }))

// `status` answers the page's look at a background import, which has no form body.
async function reviewReport(
  importReply: () => Response,
  {
    report = uploadReport(3000),
    select = () => Response.json({ confirmToken: 'confirmed' }),
    status = () => new Response(null, { status: 204 }),
  } = {},
) {
  const posted: FormData[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = init?.body as FormData | undefined
      if (!body) return status()
      posted.push(body)
      const action = body.get('action')
      if (action === 'check') return Response.json(report)
      if (action === 'select') return select()
      return importReply()
    }),
  )
  render(<UploadForm />)
  const files = screen.getByLabelText<HTMLInputElement>('Files')
  const transfer = new DataTransfer()
  transfer.items.add(new File(['contents'], 'pkg.zip'))
  files.files = transfer.files
  fireEvent.change(files)
  const review = screen.getByRole('button', { name: 'Upload and review' })
  // Flush the mocked review response without observing every node added to the report.
  await act(async () => {
    fireEvent.click(review)
  })
  // The one answer for the changed lesson plans.
  fireEvent.click(decisions().getByRole('radio', { name: 'Update them' }))
  return posted
}

// Types one letter at a time, as a person does: each keystroke is its own change.
function type(input: HTMLInputElement, text: string) {
  for (let length = 1; length <= text.length; length += 1)
    fireEvent.change(input, { target: { value: text.slice(0, length) } })
}

it('typing the password renders none of the 3,000 report rows again and is quick', async () => {
  await reviewReport(() => Response.json({}))
  const controls = decisions()
  const password = controls.getByLabelText<HTMLInputElement>(LABEL)
  expect(controls.getByRole('button', { name: 'Enter your password to import' })).toBeTruthy()

  shortFileName.calls = 0
  const started = performance.now()
  type(password, 'twelve-chars')
  const took = performance.now() - started

  expect(shortFileName.calls).toBe(0)
  expect(took).toBeLessThan(200)
  expect(password.value).toBe('twelve-chars')
  expect(
    controls.getByRole<HTMLButtonElement>('button', { name: /^Import \d+ files$/ }).disabled,
  ).toBe(false)
  // Emptying the box again asks for the password, still without rendering the rows.
  type(password, ' ')
  expect(controls.getByRole('button', { name: 'Enter your password to import' })).toBeTruthy()
  expect(shortFileName.calls).toBe(0)
})

it('draws only the row whose sub-strand, lesson or replacement choice changes', async () => {
  const report = uploadReport(3000)
  for (const index of [1, 3]) {
    report.rows[index] = { ...report.rows[index], status: 'check', picker: true }
  }
  report.rows[4] = { ...report.rows[4], status: 'replace', individual: true }
  report.plans = [{ id: 1, label: 'Cell Structure', lessons: [{ number: 2, title: 'Cells' }] }]
  await reviewReport(() => Response.json({}), { report })

  const [subStrand, otherSubStrand] = screen.getAllByLabelText<HTMLSelectElement>('Sub-strand')
  const [lesson, otherLesson] = screen.getAllByLabelText<HTMLSelectElement>('Lesson')
  const replace = screen.getByLabelText<HTMLInputElement>(/Replace the presentation for/)

  shortFileName.calls = 0
  fireEvent.change(subStrand, { target: { value: '1' } })
  expect(subStrand.value).toBe('1')
  expect(otherSubStrand.value).toBe('')
  expect(lesson.disabled).toBe(false)
  expect(otherLesson.disabled).toBe(true)
  expect(shortFileName.calls).toBe(1)

  shortFileName.calls = 0
  fireEvent.change(lesson, { target: { value: '2' } })
  expect(lesson.value).toBe('2')
  expect(shortFileName.calls).toBe(1)

  shortFileName.calls = 0
  fireEvent.click(replace)
  expect(replace.checked).toBe(true)
  // A replacement row shows the file name in both the row and the checkbox label.
  expect(shortFileName.calls).toBe(2)
})

it('sends the typed password with the import, names a wrong one, and empties the box after', async () => {
  const posted = await reviewReport(
    () => Response.json({ errors: [{ message: WRONG_PASSWORD_MESSAGE }] }, { status: 401 }),
    { report: uploadReport(2) },
  )
  const password = screen.getByLabelText<HTMLInputElement>(LABEL)
  type(password, 'wrong password')
  fireEvent.click(screen.getByRole('button', { name: /^Import \d+ files$/ }))

  expect((await screen.findByRole('alert')).textContent).toBe(WRONG_PASSWORD_MESSAGE)
  expect(posted.map((form) => form.get('action'))).toEqual(['check', 'select', 'import'])
  expect(posted[2].get('password')).toBe('wrong password')
  // Only the import carries the password.
  expect(posted[1].get('password')).toBeNull()
  expect(screen.getByLabelText<HTMLInputElement>(LABEL).value).toBe('')
  expect(screen.getByRole('button', { name: 'Enter your password to import' })).toBeTruthy()
})

it('empties the password box on Cancel', async () => {
  await reviewReport(() => Response.json({}), { report: uploadReport(2) })
  type(screen.getByLabelText<HTMLInputElement>(LABEL), 'secret')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByLabelText(LABEL)).toBeNull()
})

// Anything else that redraws the page leaves the rows alone while the report and choices stay the
// same: pressing Import (busy, keep the page open), an error, and a background import's progress.
it('pressing Import and a failed step draw none of the 3,000 rows again', async () => {
  await reviewReport(() => Response.json({}), {
    select: () =>
      Response.json({ errors: [{ message: 'Something went wrong.' }] }, { status: 500 }),
  })
  const controls = decisions()
  type(controls.getByLabelText<HTMLInputElement>(LABEL), 'secret')
  shortFileName.calls = 0
  fireEvent.click(controls.getByRole('button', { name: /^Import \d+ files$/ }))
  expect(controls.getByRole('button', { name: 'Importing…' })).toBeTruthy()
  await act(async () => {})
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(controls.getByRole('button', { name: 'Enter your password to import' })).toBeTruthy()
  expect(shortFileName.calls).toBe(0)
})

it("a background import's progress draws none of the 3,000 rows again", async () => {
  const running = {
    uploadId: 'job',
    action: 'import',
    state: 'running',
    phase: 'importing',
    done: 10,
    total: 3000,
    counting: 'files',
    waiting: false,
  }
  await reviewReport(() => Response.json({ uploadId: running.uploadId }, { status: 202 }), {
    report: { ...uploadReport(3000), uploadId: 'job', background: true },
    status: () => Response.json(running),
  })
  const controls = decisions()
  type(controls.getByLabelText<HTMLInputElement>(LABEL), 'secret')
  const submit = controls.getByRole('button', { name: /^Import \d+ files$/ })
  shortFileName.calls = 0
  vi.useFakeTimers()
  try {
    await act(async () => {
      fireEvent.click(submit)
    })
    expect(
      screen.getByText('Importing… 10 of 3,000 files', { selector: '[role="status"]' }),
    ).toBeTruthy()
    expect(shortFileName.calls).toBe(0)

    running.done = 25
    await act(async () => vi.advanceTimersToNextTimerAsync())
    expect(
      screen.getByText('Importing… 25 of 3,000 files', { selector: '[role="status"]' }),
    ).toBeTruthy()
    expect(shortFileName.calls).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
