// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { UpdateLesson3 } from '@/app/(frontend)/update-lesson3/UpdateLesson3'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('waits for server status before offering to look for updates', async () => {
  const markup = document.createElement('div')
  markup.innerHTML = renderToString(<UpdateLesson3 />)
  const lookForUpdates = () => within(markup).getByRole('button', { name: 'Look for updates' })

  const fetchUpdate = vi.fn(async (url: string) =>
    url.endsWith('/status')
      ? Response.json({ installed: 'v1.2', busy: false, backupsOK: true, past: [] })
      : Response.json({
          candidates: [
            {
              id: 'a'.repeat(64),
              source: 'usb',
              version: 'v1.3',
              at: '2026-12-14T12:00:00Z',
              bytes: 800_000_000,
            },
          ],
        }),
  )
  vi.stubGlobal('fetch', fetchUpdate)

  expect(lookForUpdates()).toHaveProperty('disabled', true)
  document.body.append(markup)
  render(<UpdateLesson3 />, { container: markup, hydrate: true })
  expect(lookForUpdates()).toHaveProperty('disabled', true)
  await screen.findByText('Installed version v1.2')
  expect(lookForUpdates()).toHaveProperty('disabled', false)
  fireEvent.click(lookForUpdates())
  expect(await screen.findByRole('button', { name: 'Update to v1.3…' })).toHaveProperty(
    'disabled',
    false,
  )
  expect(fetchUpdate).toHaveBeenCalledWith(
    '/api/update-control/run',
    expect.objectContaining({ body: JSON.stringify({ job: 'find' }) }),
  )
})
