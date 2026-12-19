// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BackupJobsPanel } from '../../src/components/Manage/BackupJobsPanel'
import { OffsiteBackup } from '../../src/components/Manage/OffsiteBackup'

const panel = vi.hoisted(() => ({ open: true }))
vi.mock('../../src/components/Manage/Accordion', () => ({ usePanelOpen: () => panel.open }))
vi.mock('next/navigation', () => {
  const router = { refresh: vi.fn(), replace: vi.fn() }
  return { useRouter: () => router }
})

beforeEach(() => {
  vi.useFakeTimers()
  panel.open = true
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// A backup is running on the server, so the Backups panel reads every second.
const backupRunning = () => Response.json({ jobs: [], active: { id: 7, progress: 'backup' } })
const idle = () => Response.json({ jobs: [] })

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

it('makes one request per interval for two open backup panels', async () => {
  const fetch = vi.fn(async () => backupRunning())
  vi.stubGlobal('fetch', fetch)
  render(
    <>
      <BackupJobsPanel usb={false} />
      <OffsiteBackup open />
    </>,
  )
  await advance(0)
  expect(fetch).toHaveBeenCalledTimes(1)
  await advance(1000)
  expect(fetch).toHaveBeenCalledTimes(2)
  await advance(2000)
  expect(fetch).toHaveBeenCalledTimes(4)
})

it('stops requests when the last open backup panel closes', async () => {
  const fetch = vi.fn(async () => backupRunning())
  vi.stubGlobal('fetch', fetch)
  const { rerender } = render(
    <>
      <BackupJobsPanel usb={false} />
      <OffsiteBackup open />
    </>,
  )
  await advance(1000)
  const reads = fetch.mock.calls.length
  panel.open = false
  rerender(
    <>
      <BackupJobsPanel usb={false} />
      <OffsiteBackup open={false} />
    </>,
  )
  await advance(60_000)
  expect(fetch).toHaveBeenCalledTimes(reads)
})

it('reads an idle off-site panel every 30 s', async () => {
  const fetch = vi.fn(async () => idle())
  vi.stubGlobal('fetch', fetch)
  render(<OffsiteBackup open />)
  await advance(0)
  expect(fetch).toHaveBeenCalledTimes(1)
  await advance(29_999)
  expect(fetch).toHaveBeenCalledTimes(1)
  await advance(1)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('reads a Backups panel with a restore journal every 5 s, as before', async () => {
  const fetch = vi.fn(async () =>
    Response.json({ jobs: [], restore: { journal: { id: 'j1', state: 'accepted' } } }),
  )
  vi.stubGlobal('fetch', fetch)
  render(<BackupJobsPanel usb={false} />)
  await advance(0)
  expect(fetch).toHaveBeenCalledTimes(1)
  await advance(4999)
  expect(fetch).toHaveBeenCalledTimes(1)
  await advance(1)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('keeps reading after a failed read', async () => {
  let fail = true
  const fetch = vi.fn(async () => {
    if (fail) {
      fail = false
      throw new TypeError('Failed to fetch')
    }
    return idle()
  })
  vi.stubGlobal('fetch', fetch)
  render(<OffsiteBackup open />)
  await advance(0)
  expect(fetch).toHaveBeenCalledTimes(1)
  await advance(30_000)
  expect(fetch).toHaveBeenCalledTimes(2)
})
