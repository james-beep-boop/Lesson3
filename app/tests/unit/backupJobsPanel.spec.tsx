// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BackupJobsPanel } from '../../src/components/Manage/BackupJobsPanel'

vi.mock('../../src/components/Manage/Accordion', () => ({ usePanelOpen: () => true }))
vi.mock('next/navigation', () => {
  const router = { refresh: vi.fn(), replace: vi.fn() }
  return { useRouter: () => router }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('loads recent backup jobs when the browser has no AbortSignal.any', async () => {
  vi.stubGlobal('AbortSignal', { timeout: AbortSignal.timeout })
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ jobs: [] }),
  })
  vi.stubGlobal('fetch', fetch)
  render(<BackupJobsPanel usb={false} />)
  await screen.findByText('No backup jobs yet.')
  expect(fetch).toHaveBeenCalledWith('/api/backup-control/recent', {
    signal: expect.objectContaining({ aborted: false }),
  })
})

const notesNotice = 'Notes for later are kept only at the school, so they are not in this copy.'
const marked = 'lesson3-20261227T030000Z-without-notes.dump.age'
const unmarked = 'lesson3-20261226T030000Z.dump.age'
const json = (body: object) => ({ ok: true, json: async () => body })

it('closes the backup picker and password form during setup while keeping an open restore visible', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/recent')) {
        return json({
          jobs: [],
          restore: { journal: { id: 'open-restore', state: 'provisional', canUndo: true } },
        })
      }
      const { job } = JSON.parse(String(init?.body))
      if (job === 'setup-start') {
        return json({ result: 'setup-ready', setup: { state: 'resume', chosen: null } })
      }
      return json({
        result: 'listed',
        backups: [
          {
            id: `disk/daily/${unmarked}`,
            place: 'disk',
            at: '2026-12-26T03:00:00Z',
            bytes: 100,
            stream: 'daily',
          },
        ],
      })
    }),
  )
  render(<BackupJobsPanel usb={false} setup={{ school: 'Test School', installation: null }} />)
  await screen.findByRole('button', { name: 'Undo restore' })
  fireEvent.click(screen.getByRole('button', { name: 'Choose a backup' }))
  await screen.findByRole('combobox', { name: 'Backup' })
  fireEvent.click(screen.getByRole('button', { name: 'Check a backup' }))
  fireEvent.change(screen.getByLabelText('Backup password', { exact: true }), {
    target: { value: 'password from a backup check' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Set up backups' }))
  await screen.findByRole('button', { name: 'Carry on' })
  expect(screen.queryByRole('combobox', { name: 'Backup' })).toBeNull()
  expect(screen.queryByLabelText('Backup password', { exact: true })).toBeNull()
  expect(screen.getByRole('button', { name: 'Undo restore' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('combobox', { name: 'Backup' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Choose a backup' })).toBeTruthy()
})

it('tells the technician to plug in the backup drive when the list is empty', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.endsWith('/recent') ? json({ jobs: [] }) : json({ result: 'listed', backups: [] }),
    ),
  )
  render(<BackupJobsPanel usb={false} />)
  await screen.findByText('No backup jobs yet.')
  fireEvent.click(screen.getByRole('button', { name: 'Choose a backup' }))
  await screen.findByText(
    "No backups found. Plug in the school's USB backup drive and choose this again.",
  )
})

it.each([
  [{ fromAnotherServer: true }, 'This backup comes from another server.'],
  [{ fromAnotherServer: false, originUnknown: true }, 'This backup may come from another server.'],
] as const)(
  'names the USB drive and warns about replacing accounts (%j)',
  async (origin, warning) => {
    const backup = {
      id: `usb-0123456789abcdef/daily/${unmarked}`,
      place: 'usb',
      at: '2026-12-26T03:00:00Z',
      bytes: 100,
      stream: 'daily',
      drive: { label: 'SCHOOL BACKUP', ...origin },
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/recent')
          ? json({ jobs: [] })
          : json({ result: 'listed', backups: [backup] }),
      ),
    )
    render(<BackupJobsPanel usb={false} />)
    await screen.findByText('No backup jobs yet.')
    fireEvent.click(screen.getByRole('button', { name: 'Choose a backup' }))
    await screen.findByRole('option', { name: /SCHOOL BACKUP/ })
    fireEvent.click(screen.getByRole('button', { name: 'Restore this backup' }))
    expect(
      screen.getByText(
        `${warning} Restoring replaces everything on this server, including its accounts. After the restore, sign in with an account from the backup.`,
      ),
    ).toBeTruthy()
  },
)

it('warns before restoring a marked copy, including one downloaded to USB', async () => {
  const backups = [
    { id: `offsite/daily/${marked}`, place: 'offsite', at: '2026-12-27T03:00:00Z' },
    { id: `usb/daily/${marked}`, place: 'usb', at: '2026-12-27T03:00:00Z' },
    { id: `offsite/daily/${unmarked}`, place: 'offsite', at: '2026-12-26T03:00:00Z' },
  ].map((backup) => ({ ...backup, bytes: 100, stream: 'daily' }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.endsWith('/recent') ? json({ jobs: [] }) : json({ result: 'listed', backups }),
    ),
  )
  render(<BackupJobsPanel usb={false} />)
  await screen.findByText('No backup jobs yet.')
  fireEvent.click(screen.getByRole('button', { name: 'Choose a backup' }))
  const picker = await screen.findByRole('combobox', { name: 'Backup' })
  const confirm = () => fireEvent.click(screen.getByRole('button', { name: 'Restore this backup' }))

  confirm()
  expect(screen.getByText(notesNotice)).toBeTruthy()
  fireEvent.change(picker, { target: { value: backups[1].id } })
  confirm()
  expect(screen.getByText(notesNotice)).toBeTruthy()
  fireEvent.change(picker, { target: { value: backups[2].id } })
  confirm()
  expect(screen.queryByText(notesNotice)).toBeNull()
})

it.each([
  ['restore', `disk/daily/${marked}`, true],
  ['restore', `offsite/daily/${unmarked}`, false],
  ['restore', `disk/premigrate/lesson3-20261228T030000Z-premigrate-${marked}`, false],
  ['resume', 'a'.repeat(32), true],
])('reports whether the completed %s restored a copy without notes', async (job, target, warns) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      json({
        jobs: [],
        restore: {
          receipt: {
            job,
            target,
            at: '2026-12-27T05:00:00Z',
            actor: 'School administrator',
            result: 'restore-finished',
          },
          journal: job === 'resume' ? { state: 'provisional', notesOmitted: true } : null,
        },
      }),
    ),
  )
  render(<BackupJobsPanel usb={false} />)
  await screen.findByText(/The recovery step finished/)
  expect(Boolean(screen.queryByText(notesNotice))).toBe(warns)
})

it.each([
  { state: 'provisional', notesOmitted: true, warns: true },
  { state: 'accepted', notesOmitted: true, warns: true },
  { state: 'undone', notesOmitted: true, warns: false },
  { state: 'undo-swapped', notesOmitted: true, warns: false },
  { state: 'staging', notesOmitted: true, warns: false },
  { state: 'provisional', notesOmitted: undefined, warns: false },
])('uses the $state journal (notes omitted: $notesOmitted) over an old receipt', async (row) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      json({
        jobs: [],
        restore: {
          receipt: {
            job: 'restore',
            target: `offsite/daily/${marked}`,
            at: '2026-12-27T05:00:00Z',
            actor: 'School administrator',
            result: 'restore-finished',
          },
          journal: { state: row.state, notesOmitted: row.notesOmitted },
        },
      }),
    ),
  )
  render(<BackupJobsPanel usb={false} />)
  await screen.findByText(/The recovery step finished/)
  expect(Boolean(screen.queryByText(notesNotice))).toBe(row.warns)
})
