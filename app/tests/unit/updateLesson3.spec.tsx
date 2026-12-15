// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { UpdateLesson3 } from '@/app/(frontend)/update/UpdateLesson3'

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

const statusAndFind = (extra?: (url: string, body: string) => Response | undefined) =>
  vi.fn(async (url: string, init?: RequestInit) => {
    const answer = extra?.(url, String(init?.body ?? ''))
    if (answer) return answer
    return url.endsWith('/status')
      ? Response.json({ installed: 'v1.2', busy: false, backupsOK: true, past: [] })
      : Response.json({ candidates: [] })
  })

it('offers no internet source on an Offline school; phone, USB key and image stay (issue 897)', async () => {
  vi.stubGlobal('fetch', statusAndFind())
  render(<UpdateLesson3 online={false} />)
  await screen.findByText('Installed version v1.2')
  expect(screen.queryByRole('button', { name: 'Check the internet' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Look for updates' }))
  expect(await screen.findByRole('heading', { name: 'USB key' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Server image' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'This phone' })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Internet' })).toBeNull()
})

it('on an Online school, says plainly when the internet cannot be reached (issue 897)', async () => {
  const message =
    "Couldn't reach the internet today. You can still update from this phone, a USB key or the server image."
  vi.stubGlobal(
    'fetch',
    statusAndFind((url, body) =>
      body.includes('check-online') ? Response.json({ candidates: [], message }) : undefined,
    ),
  )
  render(<UpdateLesson3 online />)
  await screen.findByText('Installed version v1.2')
  fireEvent.click(screen.getByRole('button', { name: 'Look for updates' }))
  expect(await screen.findByRole('heading', { name: 'Internet' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Check the internet' }))
  expect(await screen.findByText(message)).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})
