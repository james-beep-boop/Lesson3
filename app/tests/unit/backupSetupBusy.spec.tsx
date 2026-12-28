// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../src/components/Manage/Accordion', () => ({ usePanelOpen: () => true }))
vi.mock('next/navigation', () => {
  const router = { refresh: vi.fn(), replace: vi.fn() }
  return { useRouter: () => router }
})

const { BackupSetup } = await import('@/components/Manage/BackupSetup')
const { BackupJobsPanel } = await import('@/components/Manage/BackupJobsPanel')

const words = 'cactus-hazard-tumble-ninth'
const busyLine = 'A backup job is already running'

// A server like the real one (endpoints/backupJobs.ts and school/backup-job.sh). One job at a time holds
// it. Every setup job is recorded in Recent backup jobs, also when the answer is "busy"; status is not.
// After its result, setup keeps holding the server until it has restarted the app.
let held: boolean
let finished: boolean
let jobs: { id: number; job: string; result: string; actor: string; createdAt: string }[]

function run(job: string) {
  if (job === 'status') return { result: held ? 'busy' : 'status-ready' }
  let result = held ? 'busy' : 'set-up'
  if (!held && job === 'setup-start') result = 'setup-ready'
  if (!held && job === 'usb-list') result = 'usb-listed'
  if (result === 'set-up' && job === 'setup' && !finished) finished = held = true
  const id = jobs.length + 1
  jobs.unshift({ id, job, result, actor: 'Admin', createdAt: '2026-12-28T08:00:00Z' })
  if (job === 'setup') return { id }
  return {
    result,
    drives: [],
    setup: { state: 'new', schedule: 'timer', disk: '/var/lib/lesson3-backups', password: words },
  }
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
async function press(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
  await pass(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  held = finished = false
  jobs = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const body = url.endsWith('/recent')
        ? { jobs: [...jobs] }
        : run((JSON.parse(String(init.body)) as { job: string }).job)
      return { ok: true, status: 200, json: async () => body }
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Manage → Backups, with setup's last question answered but not sent. */
async function openSetup() {
  render(
    <>
      <BackupSetup school="Test School" installation={null} />
      <BackupJobsPanel usb={false} />
    </>,
  )
  await press('Set up backups')
  await press('Continue')
  await press('I have written it down')
  fireEvent.change(screen.getByLabelText('Type the backup password from your paper'), {
    target: { value: words },
  })
}

/** The panel reads Recent backup jobs when it opens, so open it again to see every line. */
async function recentJobs() {
  cleanup()
  render(<BackupJobsPanel usb={false} />)
  await pass(0)
  return screen.getAllByRole('listitem').map((item) => item.textContent)
}

it('keeps showing progress while its own setup still holds the server', async () => {
  await openSetup()
  await press('Set up backups')
  await pass(20_000)
  expect(held).toBe(true)
  expect(screen.getByText('Preparing the recovery sheet. Keep this page open…')).toBeTruthy()
  expect(document.body.textContent).not.toContain(busyLine)

  held = false
  await pass(5000)
  expect(screen.getByRole('dialog', { name: 'Recovery sheet' })).toBeTruthy()
  const lines = await recentJobs()
  expect(lines.join()).not.toContain(busyLine)
  expect(lines.filter((line) => line?.includes('Set up backups'))).toHaveLength(2)
})

it('says that a job is already running when another job holds the server', async () => {
  await openSetup()
  held = true
  await press('Set up backups')
  expect(screen.getByText(busyLine).getAttribute('role')).toBe('status')
  expect((await recentJobs()).join()).toContain(busyLine)
})
