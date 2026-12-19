// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { OffsiteBackup } from '../../src/components/Manage/OffsiteBackup'

vi.mock('../../src/components/Manage/Accordion', () => ({ usePanelOpen: () => true }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// The off-site panel asks for a one-time code; the server's refusal of that request decides the
// message the panel shows.
it.each([
  [409, 'A backup job is already running.'],
  [403, 'Choose Online school to use off-site backups.'],
  [500, 'Could not confirm the off-site backup. Try again in a moment.'],
])('shows the message for a %i answer to the enrolment request', async (status, message) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? new Response('{}', { status })
        : new Response(JSON.stringify({ jobs: [] }), { status: 200 }),
    ),
  )
  render(<OffsiteBackup open />)
  fireEvent.click(
    await screen.findByRole('button', { name: 'Also back up to kenyalessons.org (off-site)' }),
  )
  fireEvent.change(screen.getByLabelText('One-time code from ARES'), {
    target: { value: 'a'.repeat(43) },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Start off-site backup' }))
  expect(await screen.findByText(message)).toBeTruthy()
})
