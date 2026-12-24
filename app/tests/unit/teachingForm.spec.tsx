// @vitest-environment jsdom
import React, { Profiler } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TeachingForm } from '@/app/(frontend)/what-i-teach/TeachingForm'
import type { GridColumn, GridRow } from '@/lib/teachingGrid'

const realLocation = window.location
const replace = vi.fn()
const fetchMock = vi.fn(async () => new Response('{"canAsk":[]}', { status: 200 }))

const columns: GridColumn[] = [{ grade: 10 }, { grade: 11, comingLater: true }, { grade: 12 }]
const rows: GridRow[] = [
  { id: 1, name: 'Biology', cells: { 10: { id: 11 }, 12: { id: 12 } } },
  { id: 2, name: 'Chemistry', cells: { 10: { id: 21 } } },
  { id: 3, name: 'Physics', cells: { 10: { id: 31 } } },
]

const showForm = (teaches: number[] = []) =>
  render(<TeachingForm rows={rows} columns={columns} userId={5} teaches={teaches} next="/guide" />)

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

describe('What do you teach?', () => {
  it('pre-ticks saved subjects and separately offers eligible subjects with nothing ticked', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"canAsk":[11,21]}', { status: 200 }))
    const nextHeading = { name: 'Would you also like to help edit?' }
    let focusOnAdvance: Element | null = null
    render(
      <Profiler
        id="teaching-form"
        onRender={() => {
          // Observe the first commit of the new step, before passive effects can move focus.
          if (screen.queryByRole('heading', nextHeading)) focusOnAdvance ??= document.activeElement
        }}
      >
        <TeachingForm rows={rows} columns={columns} userId={5} teaches={[11, 12]} next="/guide" />
      </Profiler>,
    )
    const biology = () =>
      screen.getByRole('checkbox', { name: 'Biology, Grade 10' }) as HTMLInputElement
    const chemistry = () =>
      screen.getByRole('checkbox', { name: 'Chemistry, Grade 10' }) as HTMLInputElement
    expect(biology().checked).toBe(true)
    expect(chemistry().checked).toBe(false)
    fireEvent.click(chemistry())
    const save = screen.getByRole('button', { name: 'Save' })
    save.focus()
    fireEvent.click(save)

    const heading = await screen.findByRole('heading', nextHeading)
    expect(focusOnAdvance).toBe(heading)
    expect(document.activeElement).toBe(heading)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sentUrl(0)).toBe('/api/users/5/teaches')
    expect(sentBody(0)).toEqual({ subjectGradeIds: [11, 12, 21] })
    expect(replace).not.toHaveBeenCalled()
    expect(biology().checked).toBe(false)
    expect(chemistry().checked).toBe(false)
    expect(screen.getAllByRole('checkbox')).toHaveLength(2)
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Subject',
      'Grade',
      '10',
    ])

    fireEvent.click(biology())
    fireEvent.click(screen.getByRole('button', { name: 'Ask for editing access (1)' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/guide'))
    expect(sentUrl(1)).toBe('/api/editing-access-requests/submit')
    expect(sentBody(1)).toEqual({ subjectGradeIds: [11] })
  })

  it('continues without a request when the teacher says No thanks', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"canAsk":[11]}', { status: 200 }))
    showForm([11])
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fireEvent.click(await screen.findByRole('button', { name: 'No thanks' }))
    expect(replace).toHaveBeenCalledWith('/guide')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('finishes immediately when there is nothing to ask for', async () => {
    showForm([11])
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/guide'))
    expect(screen.queryByRole('heading', { name: 'Would you also like to help edit?' })).toBeNull()
  })

  it('allows an empty list to replace previously saved choices', async () => {
    showForm([11])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Biology, Grade 10' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/guide'))
    expect(sentBody(0)).toEqual({ subjectGradeIds: [] })
  })

  it('Skip for now finishes the step without replacing the saved list', async () => {
    showForm([11])
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/guide'))
    expect(sentUrl(0)).toBe('/api/users/5/teaches')
    expect(sentBody(0)).toEqual({ skip: true })
  })
})

describe('Message the Site Administrator', () => {
  it('sends only the note, never a recipient, and confirms it was sent', async () => {
    showForm()
    fireEvent.click(screen.getByRole('button', { name: 'Message the Site Administrator' }))
    const note = screen.getByLabelText('Message to the Site Administrator')
    const send = screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement
    expect(send.disabled).toBe(true)
    fireEvent.change(note, { target: { value: '  I also teach Agriculture, Grade 11.  ' } })
    fireEvent.click(send)
    const sent = await screen.findByText('Your message was sent to the Site Administrator.')
    expect(sent.className).toBe('inline-success')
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
    showForm()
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
    showForm()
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
    showForm()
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
