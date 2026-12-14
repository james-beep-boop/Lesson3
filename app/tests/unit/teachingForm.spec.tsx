// @vitest-environment jsdom
/**
 * What do you teach? (#856): the buttons say what they do, a teacher can message the Site
 * Administrator about a subject or grade that isn't listed, and a teacher with nothing left to ask
 * for gets Continue instead of the request buttons.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { canEditEveryOpenCell, type GridColumn, type GridRow } from '@/lib/teachingGrid'

const refresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

const { TeachingForm } = await import('@/app/(frontend)/what-i-teach/TeachingForm')

const realLocation = window.location
const replace = vi.fn()
const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }))

const columns: GridColumn[] = [{ grade: 10 }, { grade: 11, comingLater: true }, { grade: 12 }]
const rows: GridRow[] = [
  {
    id: 1,
    name: 'Biology',
    cells: { 10: { id: 11, state: 'available' }, 12: { id: 12, state: 'available' } },
  },
  { id: 2, name: 'Chemistry', cells: { 12: { id: 22, state: 'granted' } } },
]
const allGranted: GridRow[] = [
  // A Grade 11 cell is in a Coming later column, so it is not open and cannot be asked for.
  {
    id: 1,
    name: 'Biology',
    cells: { 10: { id: 11, state: 'granted' }, 11: { id: 13, state: 'available' } },
  },
  { id: 2, name: 'Chemistry', cells: { 12: { id: 22, state: 'granted' } } },
]

const sentBody = (call: number) =>
  JSON.parse((fetchMock.mock.calls[call] as unknown as [string, RequestInit])[1].body as string)
const sentUrl = (call: number) => (fetchMock.mock.calls[call] as unknown as [string])[0]

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...realLocation, replace },
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
  fetchMock.mockClear()
  replace.mockClear()
})

describe('canEditEveryOpenCell', () => {
  it.each<[string, GridRow[], GridColumn[], boolean]>([
    ['a cell still to ask for', rows, columns, false],
    ['every open cell Can edit', allGranted, columns, true],
    [
      'a Pending cell',
      [{ id: 1, name: 'Biology', cells: { 10: { id: 11, state: 'pending' } } }],
      columns,
      false,
    ],
    ['no subjects', [], columns, true],
    ['every grade Coming later', rows, columns.map((c) => ({ ...c, comingLater: true })), true],
  ])('%s → %s', (_label, gridRows, gridColumns, expected) => {
    expect(canEditEveryOpenCell(gridRows, gridColumns)).toBe(expected)
  })
})

describe('What do you teach? buttons', () => {
  it('counts the ticked boxes in Send editing requests (N)', async () => {
    render(<TeachingForm rows={rows} columns={columns} next="/guide" />)
    const send = () => screen.getByRole('button', { name: /^Send editing requests/ })
    expect(send().textContent).toBe('Send editing requests (0)')
    expect((send() as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Biology, Grade 10' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Biology, Grade 12' }))
    expect(send().textContent).toBe('Send editing requests (2)')
    fireEvent.click(send())
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/guide'))
    expect(sentBody(0)).toEqual({ subjectGradeIds: [11, 12], skip: false })
    expect(screen.queryByText(/I don't teach these/)).toBeNull()
  })

  it('Skip for now finishes the step as before', async () => {
    render(<TeachingForm rows={rows} columns={columns} next="/guide" />)
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/guide'))
    expect(sentUrl(0)).toBe('/api/editing-access-requests/submit')
    expect(sentBody(0)).toEqual({ subjectGradeIds: [], skip: true })
  })

  it('offers Continue instead of the request buttons when every open cell is Can edit', async () => {
    render(<TeachingForm rows={allGranted} columns={columns} next="/guide" />)
    expect(screen.getByText('You can already edit everything on this site.')).toBeTruthy()
    expect(screen.getByRole('table', { name: 'What you teach' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Send editing requests/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Message the Site Administrator' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/guide'))
    expect(sentBody(0)).toEqual({ subjectGradeIds: [], skip: true })
  })

  it('keeps the same three buttons on a visit from the account menu', () => {
    render(<TeachingForm rows={rows} columns={columns} next={null} />)
    for (const name of [
      'Send editing requests (0)',
      'Skip for now',
      'Message the Site Administrator',
    ]) {
      expect(screen.getByRole('button', { name })).toBeTruthy()
    }
  })
})

describe('Message the Site Administrator', () => {
  it('sends only the note, never a recipient, and confirms it was sent', async () => {
    render(<TeachingForm rows={rows} columns={columns} next="/guide" />)
    fireEvent.click(screen.getByRole('button', { name: 'Message the Site Administrator' }))
    const note = screen.getByLabelText('Message to the Site Administrator')
    const send = screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement
    expect(send.disabled).toBe(true)
    fireEvent.change(note, { target: { value: '  I also teach Agriculture, Grade 11.  ' } })
    fireEvent.click(send)
    await screen.findByText('Your message was sent to the Site Administrator.')
    expect(sentUrl(0)).toBe('/api/messages/to-site-administrators')
    expect(sentBody(0)).toEqual({ body: 'I also teach Agriculture, Grade 11.' })
    expect(screen.queryByLabelText('Message to the Site Administrator')).toBeNull()
    // Sending a message does not finish the first-sign-in step.
    expect(replace).not.toHaveBeenCalled()
  })

  it('shows the server’s reason when the message is refused, such as the daily limit', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ errors: [{ message: 'Daily message limit reached.' }] }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    render(<TeachingForm rows={rows} columns={columns} next={null} />)
    fireEvent.click(screen.getByRole('button', { name: 'Message the Site Administrator' }))
    fireEvent.change(screen.getByLabelText('Message to the Site Administrator'), {
      target: { value: 'Agriculture please' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Daily message limit reached.')
    expect(screen.queryByText('Your message was sent to the Site Administrator.')).toBeNull()
  })

  it('cannot be closed or reopened while a send is pending, so a later draft is never lost', async () => {
    let finish: (response: Response) => void = () => {}
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (finish = resolve)))
    render(<TeachingForm rows={rows} columns={columns} next={null} />)
    const toggle = screen.getByRole('button', {
      name: 'Message the Site Administrator',
    }) as HTMLButtonElement
    fireEvent.click(toggle)
    fireEvent.change(screen.getByLabelText('Message to the Site Administrator'), {
      target: { value: 'Agriculture, Grade 11' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await screen.findByRole('button', { name: 'Sending…' })
    expect(toggle.disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    fireEvent.click(toggle)
    expect(screen.getByLabelText('Message to the Site Administrator')).toBeTruthy()

    finish(new Response('{"sent":2}', { status: 200 }))
    await screen.findByText('Your message was sent to the Site Administrator.')
    expect(toggle.disabled).toBe(false)
    fireEvent.click(toggle)
    const second = screen.getByLabelText('Message to the Site Administrator') as HTMLTextAreaElement
    expect(second.value).toBe('')
    expect(second.disabled).toBe(false)
  })

  it('opens the toggle again after a refused send', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 500 }))
    render(<TeachingForm rows={rows} columns={columns} next={null} />)
    const toggle = screen.getByRole('button', {
      name: 'Message the Site Administrator',
    }) as HTMLButtonElement
    fireEvent.click(toggle)
    fireEvent.change(screen.getByLabelText('Message to the Site Administrator'), {
      target: { value: 'Agriculture' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await screen.findByRole('alert')
    expect(toggle.disabled).toBe(false)
    expect(
      (screen.getByLabelText('Message to the Site Administrator') as HTMLTextAreaElement).value,
    ).toBe('Agriculture')
  })
})
