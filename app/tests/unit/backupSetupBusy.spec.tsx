// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { formatErrors, type APIError, type PayloadRequest } from 'payload'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { backupJobsEndpoints } from '@/endpoints/backupJobs'
import * as host from '@/lib/backupJobs'

vi.mock('../../src/components/Manage/Accordion', () => ({ usePanelOpen: () => true }))
vi.mock('next/navigation', () => {
  const router = { refresh: vi.fn(), replace: vi.fn() }
  return { useRouter: () => router }
})

const { BackupSetup } = await import('@/components/Manage/BackupSetup')
const { BackupJobsPanel } = await import('@/components/Manage/BackupJobsPanel')

const words = 'cactus-hazard-tumble-ninth'
const busyLine = 'A backup job is already running'
const materialsLine =
  'Teaching materials are being installed. Wait until that is finished, then set up backups. This page will let you go on then.'

// The page talks to the real endpoints with fake storage and a fake host. Setup keeps holding the
// host after its result, until it has restarted the app.
let held: boolean
let finished: boolean
let firstBackupFailed: boolean
let nextId: number
let teachingMaterialsBusy: boolean
let restoredDrive: boolean
const drive = '0123456789abcdef'
let jobs: { id: number; job: string; result: string }[]

const ran = vi.spyOn(host, 'runHostBackupJob').mockImplementation((async ({
  job,
  recovery,
  password,
}: {
  job: string
  recovery?: string
  password?: string
}) => {
  if (held) return { result: 'busy', backups: [] }
  if (job === 'usb-list') {
    const drives = restoredDrive
      ? [
          {
            id: drive,
            label: 'School',
            folder: '/media/school/lesson3-backups',
            freeBytes: 10 ** 9,
          },
        ]
      : []
    return { result: 'usb-listed', backups: [], drives }
  }
  if (job === 'setup-start') {
    const setup = { state: 'new', schedule: 'timer', password: words }
    return { result: 'setup-ready', backups: [], setup }
  }
  if (job === 'setup' && firstBackupFailed) return { result: 'backup-failed', backups: [] }
  if (job === 'setup' && restoredDrive) {
    if (recovery === 'reuse' && password !== 'from the earlier sheet') {
      return { result: 'wrong-password', backups: [] }
    }
    if (recovery === 'reuse') finished = true
    return { result: finished ? 'set-up' : 'usb-earlier-key', backups: [] }
  }
  if (job === 'setup' && !finished) finished = held = true
  return { result: 'set-up', backups: [] }
}) as never)

const payload = {
  config: {},
  logger: { error: () => {} },
  findByID: async () => ({ roles: ['siteAdmin'], _verified: true }),
  findGlobal: async () => ({ features: {} }),
  find: async ({ collection }: { collection: string }) => {
    if (collection === 'payload-jobs') return { docs: teachingMaterialsBusy ? [{ id: 1 }] : [] }
    return { docs: [...jobs].reverse() }
  },
  create: async ({ data }: { data: { job: string; result: string } }) => {
    const row = { ...data, createdAt: '2026-12-28T08:00:00Z', id: nextId++ }
    jobs.push(row)
    return row
  },
  update: async ({ id, data }: { id: number; data: object }) =>
    Object.assign(
      jobs.find((row) => row.id === id)!,
      data,
    ),
  delete: async ({ id }: { id: number }) => {
    jobs = jobs.filter((row) => row.id !== id)
  },
}

async function serve(url: string, init?: RequestInit) {
  const request = new Request(`http://school.test${url}`, {
    method: init?.method,
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
    body: init?.body,
  })
  const { handler } = backupJobsEndpoints.find(({ path }) => url.endsWith(path))!
  try {
    return await handler({
      user: { id: 7, name: 'Admin', collection: 'users', roles: ['siteAdmin'] },
      context: {},
      headers: request.headers,
      body: request.body,
      payload,
    } as unknown as PayloadRequest)
  } catch (error) {
    return Response.json(formatErrors(error as APIError), { status: (error as APIError).status })
  }
}

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
    // The endpoints read real request streams, which fake timers do not wait for.
    await new Promise((resolve) => setImmediate(resolve))
  })
/** Lets time pass until `look` finds what it wants, for at most 20 seconds of the page's time. */
async function until<T>(look: () => T): Promise<T> {
  for (let tries = 0; tries < 400; tries++) {
    try {
      return look()
    } catch {
      await pass(50)
    }
  }
  return look()
}
const press = async (name: string) =>
  fireEvent.click(await until(() => screen.getByRole('button', { name })))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  held = finished = firstBackupFailed = teachingMaterialsBusy = restoredDrive = false
  nextId = 1
  ran.mockClear()
  jobs = []
  vi.stubEnv('BACKUP_BROWSER_CONTROL', '1')
  vi.stubGlobal('fetch', vi.fn(serve))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function showBackups(usb = false) {
  render(<BackupJobsPanel usb={usb} setup={{ school: 'Test School', installation: null }} />)
  await until(() =>
    expect(screen.getByRole('button', { name: 'Set up backups' })).toHaveProperty(
      'disabled',
      false,
    ),
  )
}

function expectJobButtons(visible: boolean, usb = false) {
  for (const name of [usb ? 'Back up to USB' : 'Back up now', 'Choose a backup']) {
    expect(!!screen.queryByRole('button', { name, hidden: true })).toBe(visible)
  }
  expect(screen.getByRole('heading', { name: 'Recent backup jobs', hidden: true })).toBeTruthy()
}

/** Manage → Backups, with setup's last question answered but not sent. */
async function openSetup() {
  await showBackups()
  expectJobButtons(true)
  await press('Set up backups')
  expectJobButtons(false)
  await press('Continue')
  await press('I have written it down')
  const typed = await until(() => screen.getByLabelText('Type the backup password from your paper'))
  fireEvent.change(typed, { target: { value: words } })
}

it('cancels from the drive choice and both password steps without sending a job', async () => {
  await showBackups(true)
  expectJobButtons(true, true)
  await press('Set up backups')
  await until(() => screen.getByText('Where should the backups go?'))
  expectJobButtons(false, true)
  const drives = ran.mock.calls.length
  await press('Cancel')
  expect(ran).toHaveBeenCalledTimes(drives)
  expectJobButtons(true, true)

  await press('Set up backups')
  await press('Continue')
  expect(screen.getByTestId('suggested-password').textContent).toBe(words)
  const suggested = ran.mock.calls.length
  await press('Cancel')
  expect(ran).toHaveBeenCalledTimes(suggested)
  expect(screen.queryByText(words)).toBeNull()
  expectJobButtons(true, true)

  await press('Set up backups')
  await press('Continue')
  await press('I have written it down')
  fireEvent.change(screen.getByLabelText('Type the backup password from your paper'), {
    target: { value: words },
  })
  const typed = ran.mock.calls.length
  await press('Cancel')
  expect(ran).toHaveBeenCalledTimes(typed)
  expect(screen.queryByDisplayValue(words)).toBeNull()
  expectJobButtons(true, true)
  await press('Set up backups')
  await press('Continue')
  await press('I have written it down')
  expect(screen.getByLabelText('Type the backup password from your paper')).toHaveProperty(
    'value',
    '',
  )
})

it('shows why backup setup is off and enables it when the import ends', async () => {
  teachingMaterialsBusy = true
  render(<BackupSetup school="Test School" installation={null} />)
  const setup = screen.getByRole('button', { name: 'Set up backups' })
  expect(setup).toHaveProperty('disabled', true)
  await until(() => screen.getByText(materialsLine))
  expect(setup).toHaveProperty('disabled', true)

  teachingMaterialsBusy = false
  await until(() => expect(setup).toHaveProperty('disabled', false))
  expect(screen.queryByText(materialsLine)).toBeNull()
})

it('shows the same message if an import starts just before backup setup is submitted', async () => {
  await openSetup()
  teachingMaterialsBusy = true
  await press('Set up backups')
  await until(() => screen.getByText(materialsLine))
  const setup = screen.getByRole('button', { name: 'Set up backups' })
  expect(setup).toHaveProperty('disabled', true)
  expect(ran.mock.calls.map(([{ job }]) => job)).not.toContain('setup')

  teachingMaterialsBusy = false
  await until(() => expect(setup).toHaveProperty('disabled', false))
  expect(screen.queryByText(materialsLine)).toBeNull()
})

/** The panel reads Recent backup jobs when it opens, so open it again to see every line. */
async function recentJobs() {
  cleanup()
  render(<BackupJobsPanel usb={false} />)
  const items = await until(() => screen.getAllByRole('listitem'))
  return items.map((item) => item.textContent)
}

it('keeps showing progress while its own setup still holds the server', async () => {
  await openSetup()
  await press('Set up backups')
  await until(() => screen.getByText('Preparing the recovery sheet. Keep this page open…'))
  expectJobButtons(false)
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  const sent = () => ran.mock.calls.map(([{ job }]): string => job)
  await until(() => expect(sent().filter((job) => job === 'setup').length).toBeGreaterThan(3))
  expect(held).toBe(true)
  expect(screen.getByText('Preparing the recovery sheet. Keep this page open…')).toBeTruthy()
  expect(document.body.textContent).not.toContain(busyLine)

  held = false
  await until(() => screen.getByRole('dialog', { name: 'Recovery sheet' }))
  expectJobButtons(false)
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  try {
    await press('Close sheet')
  } finally {
    confirm.mockRestore()
  }
  expectJobButtons(true)
  // Only real jobs are sent: a status job would hold the server too, and refuse another person's job.
  expect(sent()).not.toContain('status')
  const lines = await recentJobs()
  expect(lines.join()).not.toContain(busyLine)
  expect(lines.filter((line) => line?.includes('Set up backups'))).toHaveLength(2)
})

it('says that a job is already running when another job holds the server', async () => {
  await openSetup()
  held = true
  await press('Set up backups')
  const line = await until(() => screen.getByText(busyLine))
  expect(line.getAttribute('role')).toBe('status')
  expectJobButtons(true)
  expect((await recentJobs()).join()).toContain(busyLine)
})

it('brings the backup buttons back when the first backup fails', async () => {
  firstBackupFailed = true
  await openSetup()
  await press('Set up backups')
  await until(() => screen.getByText(/The first backup did not finish/))
  expectJobButtons(true)
})

it('can cancel from the earlier key choices', async () => {
  restoredDrive = true
  await openSetup()
  await press('Set up backups')
  await until(() => screen.getByRole('button', { name: 'Start again with a new key' }))
  expectJobButtons(false)
  const sent = ran.mock.calls.length
  await press('Cancel')
  expect(ran).toHaveBeenCalledTimes(sent)
  expectJobButtons(true)
})

it('offers both choices for the earlier USB keys and retries the earlier password', async () => {
  restoredDrive = true
  await openSetup()
  await press('Set up backups')
  await until(() =>
    screen.getAllByText('The backups on this USB drive use this school’s earlier recovery key.'),
  )
  expect(screen.getByRole('button', { name: 'Start again with a new key' })).toBeTruthy()
  await press('Carry on with this school’s earlier key (recommended)')
  const enter = async (password: string) =>
    fireEvent.change(
      await until(() => screen.getByLabelText('Type the backup password from your paper')),
      {
        target: { value: password },
      },
    )
  await enter('the wrong sheet')
  await press('Carry on')
  await until(() => screen.getByText(/That password does not open the school key made earlier/))
  await enter('from the earlier sheet')
  await press('Carry on')
  await until(() => screen.getByRole('dialog', { name: 'Recovery sheet' }))
  expect(screen.getByText('from the earlier sheet')).toBeTruthy()
})
