// @vitest-environment happy-dom
/** Set up this school refuses a ZIP that can't be checked before it sends any part of it. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { SetupStatus } from '@/ingest/schoolSetup/status'
import { storedZip } from '../helpers/storedZip'

const refresh = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
// The teachers step pulls in a stylesheet the test runner can't load. It isn't shown here.
vi.mock('@/components/Manage/TeacherImportPanel', () => ({ TeacherCsvImport: () => null }))

const { SetupSteps } = await import('@/app/(frontend)/setup/SetupSteps')

afterEach(() => {
  cleanup()
  refresh.mockClear()
  vi.unstubAllGlobals()
})

function renderSetup(
  status = { state: 'empty' } as SetupStatus,
  review: object = { sources: [], token: 'review' },
) {
  const sent: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup') return Response.json(review)
      const action = String((init?.body as FormData).get('action'))
      sent.push(action)
      if (action === 'zip-status') return new Response(null, { status: 204 })
      if (action === 'start-zip') return Response.json({ id: 'staged' })
      return new Response(null, { status: 204 })
    }),
  )
  render(
    <SetupSteps
      status={status}
      school="Test School"
      code={null}
      installation={null}
      version="1.0.0"
      creator={null}
      setupAt={null}
      backups={null}
      backupSummary=""
    />,
  )
  return sent
}

it('shows the installed materials warning and links to the older copy in Manage', () => {
  renderSetup({
    finished: true,
    skipped: false,
    state: 'ready',
    planCount: 1,
    deckCount: 1,
    teachers: 0,
    progress: 'Teaching materials ready',
    done: 2,
    total: 2,
    failedCount: 0,
    notPreparedCount: 0,
    capacitySkipped: false,
    preparationId: '1:2026-12-01T00:00:00Z',
    materialsDate: '2026-12-01',
    cleanupWarnings: [
      {
        message:
          'Your materials are installed. 1 older supporting document could not be moved to Recently deleted.',
        documents: [{ id: 41, title: 'Student materials.pdf' }],
      },
    ],
  })
  expect(screen.getByText('Teaching materials ready')).toBeTruthy()
  expect(screen.getByText(/^Your materials are installed/)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Student materials.pdf' }).getAttribute('href')).toBe(
    '/manage?open=other-files.find&at=panel-other-files-find&document=41',
  )
  expect(screen.queryByRole('button', { name: 'Check sources again' })).toBeNull()
})

it('takes the Site Administrator back to the sources after an import failure', async () => {
  renderSetup({
    finished: true,
    skipped: false,
    state: 'importFailed',
    materialsDate: null,
    planCount: 0,
    deckCount: 0,
    teachers: 0,
  })
  expect(screen.getByText('The import did not finish. Check the ZIPs and try again.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Check sources again' }))
  expect(screen.getByRole('heading', { name: /^Teaching materials$/ })).toBeTruthy()
  expect(await screen.findByLabelText('Choose a ZIP on this phone or computer')).toBeTruthy()
})

function choose(file: File) {
  const input = screen.getByLabelText<HTMLInputElement>('Choose a ZIP on this phone or computer')
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  fireEvent.change(input)
}

/** A ZIP over the direct-upload size, sent in parts, whose directory claims `size` per file. */
function largeZip(count: number, size: number) {
  const bytes = storedZip([
    { name: 'padding.bin', data: Buffer.alloc(65 * 1024 * 1024) },
    ...Array.from({ length: count }, (_, i) => ({ name: `${i}.pdf`, data: Buffer.from('x') })),
  ])
  for (let at = bytes.indexOf(Buffer.from([0x50, 0x4b, 1, 2])); at >= 0;) {
    if (size) bytes.writeUInt32LE(size, at + 24)
    at = bytes.indexOf(Buffer.from([0x50, 0x4b, 1, 2]), at + 4)
  }
  return new File([new Uint8Array(bytes)], 'school.zip')
}

it('refuses a ZIP larger than 4 GB before sending any part', async () => {
  const sent = renderSetup()
  const file = new File(['PK'], 'school.zip')
  Object.defineProperty(file, 'size', { value: 4 * 1024 ** 3 + 1 })
  choose(file)
  expect((await screen.findByRole('alert')).textContent).toBe('This ZIP is larger than 4 GB.')
  expect(sent.filter((action) => action !== 'zip-status')).toEqual([])
})

it('refuses a ZIP whose files expand past 8 GB before sending any part', async () => {
  const sent = renderSetup()
  choose(largeZip(3, 0xf0000000))
  expect((await screen.findByRole('alert')).textContent).toBe('The files expand to more than 8 GB.')
  expect(sent.filter((action) => action !== 'zip-status')).toEqual([])
})

it('sends a ZIP over 64 MB in parts for the review, without the 256 MB check', async () => {
  const sent = renderSetup()
  choose(largeZip(1, 0))
  await vi.waitFor(() => expect(sent).toContain('zip-part'))
  expect(sent).not.toContain('check')
})

it('names the stored copies that move to Recently deleted before it asks for the password', async () => {
  const review = {
    sources: [
      {
        id: 'installed',
        label: 'Already on this server',
        counts: {},
        subjects: [],
        issues: [],
        notKept: ['Reference figures. Not kept. 1 file: a.pdf.'],
      },
    ],
    groups: [],
    placed: { byId: 1, byName: 0 },
    missing: [],
    replaced: [{ sentence: 'Student materials for Plants.', titles: ['Old.pdf', 'Older.pdf'] }],
    requiresPassword: true,
    token: 'review',
  }
  renderSetup(undefined, review)
  await screen.findByText('Already on this server')
  fireEvent.click(screen.getByRole('button', { name: 'See what this school will get' }))
  expect(
    await screen.findByRole('heading', { name: 'Older copies that move to Recently deleted' }),
  ).toBeTruthy()
  expect(screen.getByText(/Student materials for Plants/).textContent).toBe(
    'Student materials for Plants. Replaces “Old.pdf” and “Older.pdf”.',
  )
  expect(screen.getByText('Files in Already on this server that are not added')).toBeTruthy()
  expect(screen.getByText('Reference figures. Not kept. 1 file: a.pdf.')).toBeTruthy()
  expect(screen.getByLabelText('Enter your current password to replace files.')).toBeTruthy()

  fireEvent.change(screen.getByLabelText('Enter your current password to replace files.'), {
    target: { value: 'school password' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Use these' }))
  expect(
    await screen.findByRole('progressbar', { name: /Importing teaching materials/ }),
  ).toBeTruthy()
  expect(refresh).toHaveBeenCalledTimes(1)
})
