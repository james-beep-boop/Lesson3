// @vitest-environment happy-dom
/**
 * Set up this school on an Online school (issue 897): a lost connection is normal, not an error.
 * When the internet goes away between the check and the download, or during the download, the page
 * says so as a status, never as the red alert.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import type { SetupStatus } from '@/ingest/schoolSetup/status'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/components/Manage/TeacherImportPanel', () => ({ TeacherCsvImport: () => null }))

const { SetupSteps } = await import('@/app/(frontend)/setup/SetupSteps')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const sha256 = 'a'.repeat(64)
const release = {
  id: 'Grade 10',
  date: '2026-12-12',
  size: 1_700_000_000,
  sha256,
  url: `https://kenyalessons.org/teaching-materials/ares-2026-12-12-${sha256}.zip`,
}

function renderSetup(answers: Record<string, unknown>, onlineSchool = true) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return Response.json({ state: 'empty' })
      const { action } = JSON.parse(String(init.body)) as { action: string }
      if (action === 'preview') return Response.json({ sources: [], token: 'review' })
      return Response.json(answers[action])
    }),
  )
  render(
    <SetupSteps
      status={{ state: 'empty' } as SetupStatus}
      school="Test School"
      code={null}
      installation={null}
      version="1.0.0"
      creator={null}
      setupAt={null}
      backups={null}
      backupSummary=""
      onlineSchool={onlineSchool}
    />,
  )
}

async function checkThenDownload() {
  fireEvent.click(screen.getByRole('button', { name: 'Check online' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Download and add as a source' }))
}

it('shows the last check and the phone link when the internet went away before the download', async () => {
  const message = "Last checked less than an hour ago. Couldn't reach the internet today."
  renderSetup({
    'online-check': { state: 'available', release },
    'online-download': { state: 'offline', message, release },
  })
  await checkThenDownload()
  expect((await screen.findByText(message)).getAttribute('role')).toBe('status')
  expect(screen.getByRole('link', { name: 'Download from Kenya Lessons' })).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('shows a paused download as a status when the connection drops during it', async () => {
  const message = 'The download paused. Choose Download and add as a source to continue.'
  renderSetup({
    'online-check': { state: 'available', release },
    'online-download': { state: 'paused', message },
  })
  await checkThenDownload()
  expect((await screen.findByText(message)).getAttribute('role')).toBe('status')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('button', { name: 'Download and add as a source' })).toBeTruthy()
})

// David (issue 897): an Offline school does not check online, but it can still fetch the ZIP on a
// phone with mobile data.
it('offers an Offline school the Kenya Lessons link for a phone instead of Check online', () => {
  renderSetup({}, false)
  expect(screen.queryByRole('button', { name: 'Check online' })).toBeNull()
  const link = screen.getByRole('link', { name: 'See the ZIP size and download on Kenya Lessons' })
  expect(link.getAttribute('href')).toBe('https://kenyalessons.org/teaching-materials/')
  expect(screen.getByText(/Open the link on a phone with mobile data/)).toBeTruthy()
})

it('gives an Online school the link only after Check online, with what it found', () => {
  renderSetup({})
  expect(screen.getByRole('button', { name: 'Check online' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: /Kenya Lessons/ })).toBeNull()
})
