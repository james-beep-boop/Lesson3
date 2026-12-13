// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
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
