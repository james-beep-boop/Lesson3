// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

const { BackupSetup } = await import('@/components/Manage/BackupSetup')

const words = 'cactus-hazard-tumble-ninth'
const folder = '/media/school/KINGSTON/lesson3-backups'

// The server's answers, by job. The page sends one request per job and reads its result.
let jobs: string[] = []
const answers: Record<string, unknown> = {}

// Animation frames run only when the test says so: a frame here is "the browser paints".
let frames = new Map<number, FrameRequestCallback>()
let nextFrame = 1

function paint(count: number) {
  for (let i = 0; i < count; i++) {
    const due = [...frames.values()]
    frames = new Map()
    for (const callback of due) callback(0)
  }
}

function shownRequests() {
  return jobs.filter((job) => job === 'sheet-shown').length
}

beforeEach(() => {
  jobs = []
  frames = new Map()
  nextFrame = 1
  answers['setup-start'] = {
    result: 'setup-ready',
    setup: {
      state: 'sheet',
      chosen: { kind: 'usb', place: folder },
      schedule: 'timer',
      disk: '/var/lib/lesson3-backups',
    },
  }
  answers.setup = { result: 'set-up' }
  answers['sheet-shown'] = { result: 'set-up' }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const job = (JSON.parse(String(init.body)) as { job: string }).job
      jobs.push(job)
      return { ok: true, status: 200, json: async () => answers[job] }
    }),
  )
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++
    frames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id)
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Opens the page for a setup that finished while no page was open, types the paper password and
 *  waits until the recovery sheet is on screen. Nothing has been painted yet at that point. */
async function openSheet() {
  render(<BackupSetup school="Test School" installation="12345678-1234-4123-8123-123456789abc" />)
  fireEvent.click(screen.getByRole('button', { name: 'Set up backups' }))
  const typed = await screen.findByLabelText('Type the backup password from your paper')
  fireEvent.change(typed, { target: { value: words } })
  fireEvent.click(screen.getByRole('button', { name: 'Show recovery sheet' }))
  await screen.findByRole('dialog', { name: 'Recovery sheet' })
}

it('enables the setup button after the browser hydrates it', () => {
  const setup = <BackupSetup school="Test School" installation={null} />
  const server = document.createElement('div')
  server.innerHTML = renderToString(setup)
  expect(server.querySelector('button')).toHaveProperty('disabled', true)

  const { getByRole } = render(setup, { container: server, hydrate: true })
  expect(getByRole('button', { name: 'Set up backups' })).toHaveProperty('disabled', false)
})

describe('recovery sheet acknowledgement', () => {
  it('tells the server the sheet is shown only after the browser has painted it', async () => {
    await openSheet()
    // The sheet is rendered but not painted: the server still keeps it waiting.
    expect(shownRequests()).toBe(0)
    paint(1)
    expect(shownRequests()).toBe(0)
    paint(1)
    await waitFor(() => expect(shownRequests()).toBe(1))
    expect(jobs.at(-1)).toBe('sheet-shown')
    // Once is enough: painting more frames does not send it again.
    paint(3)
    expect(shownRequests()).toBe(1)
  })

  it('leaves the sheet waiting when the page closes before the sheet is painted', async () => {
    await openSheet()
    cleanup()
    paint(2)
    await act(async () => {})
    expect(shownRequests()).toBe(0)
  })
})
