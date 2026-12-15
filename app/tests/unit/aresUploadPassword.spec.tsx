// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { UploadForm } from '@/app/(frontend)/ares-upload/UploadForm'
import type { UploadReport, UploadRow } from '@/ingest/aresUpload/types'
import { WRONG_PASSWORD_MESSAGE } from '@/lib/wireError'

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

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const LABEL = 'Enter your current password to replace files'

// A big package (#888): 3,000 rows, a few of them replacements, some open and some folded.
function bigReport(): UploadReport {
  const rows: UploadRow[] = Array.from({ length: 3000 }, (_, index) => ({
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

async function reviewBigReport(importReply: () => Response) {
  const posted: FormData[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, { body }: { body: FormData }) => {
      posted.push(body)
      const action = body.get('action')
      if (action === 'check') return Response.json(bigReport())
      if (action === 'select') return Response.json({ confirmToken: 'confirmed' })
      return importReply()
    }),
  )
  render(<UploadForm />)
  const files = screen.getByLabelText<HTMLInputElement>('Files')
  const transfer = new DataTransfer()
  transfer.items.add(new File(['contents'], 'pkg.zip'))
  files.files = transfer.files
  fireEvent.change(files)
  fireEvent.click(screen.getByRole('button', { name: 'Upload and review' }))
  await screen.findByRole('group', { name: 'Check the files' })
  fireEvent.click(screen.getByRole('checkbox', { name: /^Replace all \d+ listed$/ }))
  return posted
}

// Types one letter at a time, as a person does: each keystroke is its own change.
function type(input: HTMLInputElement, text: string) {
  for (let length = 1; length <= text.length; length += 1)
    fireEvent.change(input, { target: { value: text.slice(0, length) } })
}

it('typing the password renders none of the 3,000 report rows again and is quick', async () => {
  await reviewBigReport(() => Response.json({}))
  const password = screen.getByLabelText<HTMLInputElement>(LABEL)
  expect(screen.getByRole('button', { name: 'Enter your password to import' })).toBeTruthy()

  shortFileName.calls = 0
  const started = performance.now()
  type(password, 'twelve-chars')
  const took = performance.now() - started

  expect(shortFileName.calls).toBe(0)
  expect(took).toBeLessThan(200)
  expect(password.value).toBe('twelve-chars')
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: /^Import \d+ files$/ }).disabled,
  ).toBe(false)
  // Emptying the box again asks for the password, still without rendering the rows.
  type(password, ' ')
  expect(screen.getByRole('button', { name: 'Enter your password to import' })).toBeTruthy()
  expect(shortFileName.calls).toBe(0)
})

it('sends the typed password with the import, names a wrong one, and empties the box after', async () => {
  const posted = await reviewBigReport(() =>
    Response.json({ errors: [{ message: WRONG_PASSWORD_MESSAGE }] }, { status: 401 }),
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
  await reviewBigReport(() => Response.json({}))
  type(screen.getByLabelText<HTMLInputElement>(LABEL), 'secret')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByLabelText(LABEL)).toBeNull()
})
