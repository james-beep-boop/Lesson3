// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UpdateLesson3 } from '@/app/(frontend)/update/UpdateLesson3'
import type { UpdateActivity } from '@/lib/updateProtocol'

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
  expect(screen.getByRole('heading', { name: 'Phone or computer' })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Internet' })).toBeNull()
})

it('on an Online school, says plainly when the internet cannot be reached (issue 897)', async () => {
  const message =
    "Couldn't reach the internet today. You can still update from this phone or computer, a USB key or the server image."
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

describe('status polling (issue 960)', () => {
  const candidate = {
    id: 'a'.repeat(64),
    source: 'usb',
    version: 'v1.3',
    at: '2026-12-14T12:00:00Z',
    bytes: 800_000_000,
  }
  const verified: UpdateActivity = {
    id: 'job-1',
    job: 'verify',
    source: 'usb',
    from: 'v1.2',
    to: 'v1.3',
    target: candidate.id,
    at: '2026-12-19T10:00:00Z',
    phase: 'checking',
    result: 'verified',
  }
  const running: UpdateActivity = {
    ...verified,
    job: 'update',
    result: 'running',
    phase: 'copying',
  }
  type Server = {
    busy?: boolean
    running?: boolean
    past?: UpdateActivity[]
    failStatus?: boolean
    previous?: boolean
    /** When set, a verify or go-back start waits for this before the server answers it. */
    hold?: Promise<void>
  }

  /** A fake host: status answers from `server`; the Look for updates and Update buttons work. */
  function fakeHost(server: Server) {
    return vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/status')) {
        if (server.failStatus) throw new TypeError('Failed to fetch')
        return Response.json({
          installed: 'v1.2',
          busy: !!server.busy,
          backupsOK: true,
          activity: server.running ? running : undefined,
          past: server.past ?? [],
          previous: server.previous
            ? { version: 'v1.1', at: '2026-12-01T10:00:00Z', confirmation: 'code' }
            : undefined,
        })
      }
      if (String(init?.body).includes('"verify"')) {
        await server.hold
        return Response.json({ id: 'job-1' })
      }
      if (String(init?.body).includes('"go-back"')) {
        await server.hold
        return Response.json({ id: 'job-2' })
      }
      return Response.json({ candidates: [candidate] })
    })
  }
  const statusReads = (host: ReturnType<typeof fakeHost>) =>
    host.mock.calls.filter(([url]) => String(url).endsWith('/status')).length
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    Reflect.deleteProperty(document, 'visibilityState')
  })

  it('reads every 20 s while idle, and at once when a job starts', async () => {
    const host = fakeHost({})
    vi.stubGlobal('fetch', host)
    render(<UpdateLesson3 />)
    await advance(0)
    expect(screen.getByText('Installed version v1.2')).toBeTruthy()
    expect(statusReads(host)).toBe(1)
    await advance(19_999)
    expect(statusReads(host)).toBe(1)
    await advance(1)
    expect(statusReads(host)).toBe(2)

    fireEvent.click(screen.getByRole('button', { name: 'Look for updates' }))
    await advance(0)
    const before = statusReads(host)
    fireEvent.click(screen.getByRole('button', { name: 'Update to v1.3…' }))
    await advance(0)
    expect(statusReads(host)).toBe(before + 1)
    await advance(1599)
    expect(statusReads(host)).toBe(before + 1)
    await advance(1)
    expect(statusReads(host)).toBe(before + 2)
  })

  it('reads at once and every 1.6 s while a press waits for the server to start the job', async () => {
    const server: Server = { hold: new Promise(() => {}) }
    const host = fakeHost(server)
    vi.stubGlobal('fetch', host)
    render(<UpdateLesson3 />)
    await advance(0)
    fireEvent.click(screen.getByRole('button', { name: 'Look for updates' }))
    await advance(0)
    const before = statusReads(host)
    fireEvent.click(screen.getByRole('button', { name: 'Update to v1.3…' }))
    await advance(0)
    expect(statusReads(host)).toBe(before + 1)
    await advance(1599)
    expect(statusReads(host)).toBe(before + 1)
    await advance(1)
    expect(statusReads(host)).toBe(before + 2)
  })

  it('reads at once and every 1.6 s while a Go back press waits for the server', async () => {
    const server: Server = { previous: true, hold: new Promise(() => {}) }
    const host = fakeHost(server)
    vi.stubGlobal('fetch', host)
    render(<UpdateLesson3 />)
    await advance(0)
    fireEvent.click(screen.getByRole('button', { name: 'Go back to version v1.1' }))
    fireEvent.change(screen.getByLabelText('Sign-in password'), { target: { value: 'secret' } })
    fireEvent.change(screen.getByLabelText('Type GO BACK'), { target: { value: 'GO BACK' } })
    const before = statusReads(host)
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }))
    await advance(0)
    expect(statusReads(host)).toBe(before + 1)
    await advance(1600)
    expect(statusReads(host)).toBe(before + 2)
  })

  it('shows the update prompt as soon as the job is verified (within one fast read)', async () => {
    const server: Server = {}
    vi.stubGlobal('fetch', fakeHost(server))
    render(<UpdateLesson3 />)
    await advance(0)
    fireEvent.click(screen.getByRole('button', { name: 'Look for updates' }))
    await advance(0)
    fireEvent.click(screen.getByRole('button', { name: 'Update to v1.3…' }))
    await advance(0)
    server.past = [verified]
    await advance(1599)
    expect(screen.queryByRole('heading', { name: 'Update to v1.3?' })).toBeNull()
    await advance(1)
    expect(screen.getByRole('heading', { name: 'Update to v1.3?' })).toBeTruthy()
  })

  it('reads again 1.6 s after a failed read, so a dropped request recovers quickly', async () => {
    const server: Server = { failStatus: true }
    const host = fakeHost(server)
    vi.stubGlobal('fetch', host)
    render(<UpdateLesson3 />)
    await advance(0)
    expect(statusReads(host)).toBe(1)
    server.failStatus = false
    await advance(1599)
    expect(statusReads(host)).toBe(1)
    await advance(1)
    expect(statusReads(host)).toBe(2)
    expect(screen.getByText('Installed version v1.2')).toBeTruthy()
  })

  it('keeps reading 1.6 s apart when the connection drops during a job', async () => {
    const server: Server = { busy: true, running: true }
    const host = fakeHost(server)
    vi.stubGlobal('fetch', host)
    render(<UpdateLesson3 />)
    // The first answer says a job runs, so the page reads again at once and then every 1.6 s.
    await advance(0)
    const first = statusReads(host)
    server.failStatus = true
    await advance(1600)
    expect(statusReads(host)).toBe(first + 1)
    expect(screen.getByText(/is restarting/)).toBeTruthy()
    await advance(1600)
    expect(statusReads(host)).toBe(first + 2)
  })

  it('reads at once when the page is shown again, and not while it is hidden', async () => {
    const host = fakeHost({})
    vi.stubGlobal('fetch', host)
    render(<UpdateLesson3 />)
    await advance(0)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await advance(0)
    expect(statusReads(host)).toBe(1)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    await advance(0)
    expect(statusReads(host)).toBe(2)
  })
})
