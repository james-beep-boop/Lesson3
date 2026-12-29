// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  ManageSetupMaterialsProgress,
  SetupMaterialsProgress,
} from '@/components/Manage/SetupMaterialsProgress'
import type { SetupProgress } from '@/ingest/schoolSetup/status'
import { SETUP_RECHECK_MS, teachingMaterialsProgress } from '@/lib/setupProgress'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: string }) => (
    <a href={href}>{children}</a>
  ),
}))

const base = { finished: true, skipped: false, teachers: 0, planCount: 1, deckCount: 0 }
const importing = { ...base, state: 'importing' } satisfies SetupProgress
const preparing = {
  ...base,
  state: 'preparing',
  cleanupWarnings: undefined,
  done: 13,
  total: 844,
  failedCount: 0,
  preparationId: '1:2026-12-01T00:00:00Z',
  progress: teachingMaterialsProgress(13, 844),
} satisfies SetupProgress
const stage1 = 'Step 1 of 2 — Importing teaching materials'
const stage2 = 'Step 2 of 2 — Preparing teaching materials'
const tick = (ms = 3000) => act(async () => vi.advanceTimersByTimeAsync(ms))

let fetchStatus: ReturnType<typeof vi.fn<typeof fetch>>
beforeEach(() => {
  vi.useFakeTimers()
  fetchStatus = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetchStatus)
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('shows an early failure alongside progress and polls until the final warning can be dismissed', async () => {
  const mixed = { ...preparing, failedCount: 1 }
  const failed = {
    ...mixed,
    state: 'partlyReady',
    notPreparedCount: 1,
    capacitySkipped: true,
  } as const
  fetchStatus
    .mockResolvedValueOnce(Response.json(mixed))
    .mockResolvedValueOnce(Response.json(failed))
  const page = render(<ManageSetupMaterialsProgress initialStatus={preparing} />)
  await tick()
  expect(screen.getByText(/The server is still preparing other items/)).toBeTruthy()
  expect(screen.getByRole('progressbar', { name: stage2 }).getAttribute('value')).toBe('13')
  const dismiss = 'Dismiss warning on this browser'
  expect(screen.queryByRole('button', { name: dismiss })).toBeNull()
  await tick()
  expect(screen.queryByRole('progressbar')).toBeNull()
  const heading = 'Teaching materials ready, except 1 item'
  expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
  expect(
    screen.getByText(/Teachers can still open them. The first opening takes longer/),
  ).toBeTruthy()
  const details = screen.getByText('Technical details (for the technician)').parentElement
  expect(details?.textContent).toContain('Raise ARTIFACT_CACHE_MAX_BYTES.')
  fireEvent.click(screen.getByRole('button', { name: dismiss }))
  expect(screen.queryByRole('heading', { name: heading })).toBeNull()
  page.unmount()
  const remounted = render(<ManageSetupMaterialsProgress initialStatus={failed} />)
  expect(screen.queryByRole('button', { name: dismiss })).toBeNull()
  remounted.unmount()
  render(
    <ManageSetupMaterialsProgress
      initialStatus={{ ...failed, preparationId: '2:2026-12-02T00:00:00Z' }}
    />,
  )
  expect(screen.getByRole('button', { name: dismiss })).toBeTruthy()
  await tick()
  expect(fetchStatus).toHaveBeenCalledTimes(2)
})

it('shows each stage and removes the panel when the files are ready', async () => {
  fetchStatus
    .mockResolvedValueOnce(Response.json(preparing))
    .mockResolvedValueOnce(Response.json({ ...base, state: 'ready' }))
  render(<ManageSetupMaterialsProgress initialStatus={importing} />)
  expect(screen.getByRole('progressbar', { name: stage1 }).hasAttribute('value')).toBe(false)
  expect(screen.getAllByRole('progressbar')).toHaveLength(1)
  expect(screen.getByRole('link', { name: 'Open school setup' }).getAttribute('href')).toBe(
    '/setup',
  )
  await tick()
  const progress = screen.getByRole('progressbar', { name: stage2 })
  expect(progress.getAttribute('value')).toBe('13')
  expect(progress.getAttribute('max')).toBe('844')
  expect(progress.getAttribute('aria-valuetext')).toBe(preparing.progress)
  expect(screen.getByText(preparing.progress)).toBeTruthy()
  expect(screen.getAllByRole('progressbar')).toHaveLength(1)
  await tick()
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(screen.queryByRole('link', { name: 'Open school setup' })).toBeNull()
  await tick()
  expect(fetchStatus).toHaveBeenCalledTimes(2)
})

it('shows an indeterminate bar while another request checks the prepared items', async () => {
  const checking = { ...preparing, done: undefined, progress: 'Checking prepared items.' }
  fetchStatus.mockResolvedValueOnce(Response.json(checking))
  render(<ManageSetupMaterialsProgress initialStatus={preparing} />)
  await tick()
  const bar = screen.getByRole('progressbar', { name: stage2 })
  expect(bar.hasAttribute('value')).toBe(false)
  expect(bar.getAttribute('aria-valuetext')).toBe(checking.progress)
})

it.each([
  ['partlyReady', 'Teaching materials ready, except 5 items'],
  ['preparationFailed', 'Preparing teaching materials could not start'],
] as const)(
  'checks a %s warning again and removes it once the files are ready',
  async (state, heading) => {
    const warning = {
      ...preparing,
      state,
      notPreparedCount: 5,
      capacitySkipped: false,
    } satisfies SetupProgress
    fetchStatus.mockResolvedValueOnce(Response.json({ ...base, state: 'ready' }))
    render(<ManageSetupMaterialsProgress initialStatus={warning} />)
    expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
    await tick(SETUP_RECHECK_MS - 1)
    expect(fetchStatus).not.toHaveBeenCalled()
    await tick(1)
    expect(screen.queryByRole('heading')).toBeNull()
    await tick(SETUP_RECHECK_MS)
    expect(fetchStatus).toHaveBeenCalledTimes(1)
  },
)

it.each([
  [importing, 'importFailed', 'The import did not finish. Check the ZIPs and try again.'],
  [
    preparing,
    'preparationFailed',
    'Teachers can still open their materials. The first opening may take longer.',
  ],
] as const)(
  'keeps the %s failure visible and stops checking',
  async (initialStatus, state, message) => {
    fetchStatus.mockResolvedValueOnce(
      Response.json({
        ...preparing,
        state,
        notPreparedCount: 0,
        capacitySkipped: false,
      }),
    )
    render(<ManageSetupMaterialsProgress initialStatus={initialStatus} />)
    await tick()
    expect(screen.getByText(message)).toBeTruthy()
    expect(screen.queryByText('Technical details (for the technician)')).toBeNull()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByRole('link', { name: 'Open school setup' }).getAttribute('href')).toBe(
      '/setup',
    )
    await tick()
    expect(fetchStatus).toHaveBeenCalledTimes(1)
  },
)

it('lets Manage dismiss an empty import on this browser even after more materials are added', async () => {
  const empty = {
    ...preparing,
    planCount: 0,
    progress: undefined,
    state: 'nothingToPrepare',
    done: 0,
    total: 0,
    notPreparedCount: 0,
    capacitySkipped: false,
  } as const
  fetchStatus.mockResolvedValueOnce(Response.json(empty))
  const page = render(<ManageSetupMaterialsProgress initialStatus={preparing} />)
  await tick()
  const heading = 'There were no lesson plans or presentations to prepare'
  expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
  expect(screen.queryByRole('progressbar')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss on this browser' }))
  expect(screen.queryByRole('heading', { name: heading })).toBeNull()
  page.unmount()

  const revisited = render(
    <ManageSetupMaterialsProgress initialStatus={{ ...empty, planCount: 1 }} />,
  )
  expect(screen.queryByRole('heading', { name: heading })).toBeNull()
  revisited.unmount()
  render(
    <ManageSetupMaterialsProgress
      initialStatus={{ ...empty, preparationId: '2:2026-12-02T00:00:00Z' }}
    />,
  )
  expect(screen.getByRole('heading', { name: heading })).toBeTruthy()
})

it('shows an unmeasured older result on the setup summary', () => {
  const status = {
    ...preparing,
    state: 'completionUnknown',
    notPreparedCount: undefined,
    done: undefined,
    capacitySkipped: false,
  } as const
  const manage = render(<ManageSetupMaterialsProgress initialStatus={status} />)
  expect(screen.queryByRole('heading')).toBeNull()
  manage.unmount()

  render(<SetupMaterialsProgress status={status} unavailable={false} showReady />)
  expect(
    screen.getByRole('heading', { name: 'Earlier setup did not record which items were prepared' }),
  ).toBeTruthy()
})

it('keeps the last known stage after a failed check and aborts an outstanding check on unmount', async () => {
  fetchStatus
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockImplementation(() => new Promise(() => {}))
  const { unmount } = render(<ManageSetupMaterialsProgress initialStatus={importing} />)
  await tick()
  expect(screen.getByText('Couldn’t check the latest progress.')).toBeTruthy()
  expect(screen.getByRole('progressbar', { name: stage1 })).toBeTruthy()
  await tick()
  await tick(9000)
  expect(fetchStatus).toHaveBeenCalledTimes(2)
  const signal = fetchStatus.mock.calls[1]?.[1]?.signal
  expect(signal?.aborted).toBe(false)
  unmount()
  expect(signal?.aborted).toBe(true)
  await tick()
  expect(fetchStatus).toHaveBeenCalledTimes(2)
})
