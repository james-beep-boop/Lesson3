// @vitest-environment jsdom
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const router = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))
import AuthorControls from '../../src/components/Discussions/AuthorControls'

const answer = (status: number, message?: string) =>
  new Response(JSON.stringify(message ? { errors: [{ message }] } : { ok: true }), { status })
const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => answer(200))
const sent = () => {
  const [url, init] = fetchMock.mock.calls[0]!
  return [url, JSON.parse(String(init.body))]
}
const topic = { kind: 'topic', id: 12, title: 'Title', body: 'Text', editMsLeft: 60_000 } as const
const reply = { kind: 'reply', id: 31, body: 'Text', editMsLeft: 60_000 } as const
const dialog = () => within(screen.getByRole('dialog'))
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const confirm = (name: string) => fireEvent.click(dialog().getByRole('button', { name }))

beforeEach(() => vi.stubGlobal('fetch', fetchMock))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('the buttons on your own post', () => {
  it('edits a topic’s title and text, and only when something changed', async () => {
    render(<AuthorControls {...topic} />)
    press('Edit your post')
    const save = dialog().getByRole('button', { name: 'Save' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(dialog().getByLabelText('Post'), { target: { value: ' Better text ' } })
    expect(save.disabled).toBe(false)
    fireEvent.change(dialog().getByLabelText('Title'), { target: { value: ' ' } })
    expect(save.disabled).toBe(true)
    fireEvent.change(dialog().getByLabelText('Title'), { target: { value: 'Better title' } })
    confirm('Save')
    await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce())
    expect(sent()).toEqual([
      '/api/discussion-topics/12/edit',
      { title: 'Better title', body: 'Better text' },
    ])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('withdraws a reply only after a confirmation', async () => {
    render(<AuthorControls {...reply} editMsLeft={0} />)
    expect(screen.queryByRole('button', { name: 'Edit your reply' })).toBeNull()
    press('Withdraw your reply')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(dialog().getByText(/Withdrawn by the author.*cannot be undone/)).toBeTruthy()
    confirm('Withdraw')
    await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce())
    expect(sent()).toEqual(['/api/discussion-replies/31/withdraw', {}])
  })

  it('removes Edit when the time is up, but keeps an open dialog and its text', async () => {
    vi.useFakeTimers()
    render(<AuthorControls {...reply} />)
    press('Edit your reply')
    fireEvent.change(dialog().getByLabelText('Reply'), { target: { value: 'Long new text' } })
    act(() => void vi.advanceTimersByTime(60_000))
    expect(screen.queryByRole('button', { name: 'Edit your reply' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Withdraw your reply' })).toBeTruthy()
    vi.useRealTimers()

    const refusal = 'You can edit a post only in the first 15 minutes after posting.'
    fetchMock.mockResolvedValueOnce(answer(403, refusal))
    confirm('Save')
    expect((await dialog().findByRole('alert')).textContent).toBe(refusal)
    expect((dialog().getByLabelText('Reply') as HTMLTextAreaElement).value).toBe('Long new text')
    expect(router.refresh).not.toHaveBeenCalled()
  })

  it('shows the page as it is now when the text is already gone (409)', async () => {
    fetchMock.mockResolvedValueOnce(answer(409, 'You already withdrew this post.'))
    render(<AuthorControls {...reply} />)
    press('Withdraw your reply')
    confirm('Withdraw')
    await waitFor(() => expect(router.refresh).toHaveBeenCalledOnce())
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
