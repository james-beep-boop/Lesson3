// @vitest-environment jsdom
/**
 * The foot of a thread page straight after posting (issue 755): a confirmation with Back to discussions
 * and Add a reply instead of an open reply box, and the just-posted flag taken out of the address bar so
 * a reload opens the thread as usual.
 *
 * ⚑ Re-renders, not just first renders (review of #755): Next.js keeps this component mounted while the
 * thread's query changes and while a refresh brings in new replies. What it shows must follow the flag
 * it is given now, and the reply box must never be remounted under an unfinished draft.
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

// Uncontrolled, so typed text survives a re-render and is lost only if the box is remounted.
vi.mock('../../src/components/Discussions/ReplyComposer', () => ({
  default: ({ autoFocus }: { autoFocus?: boolean }) => (
    <textarea aria-label="Reply" data-autofocus={String(!!autoFocus)} />
  ),
}))
import ReplyArea from '../../src/components/Discussions/ReplyArea'

const props = { authorId: 1, topicId: 12, joinedAtSeq: 3 }
const replyBox = () => screen.queryByLabelText<HTMLTextAreaElement>('Reply')
const confirmation = () => screen.queryByText('Your post is up.')
const typeDraft = (text: string) => fireEvent.change(replyBox()!, { target: { value: text } })

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('ReplyArea', () => {
  it('just after posting: confirmation, Back to discussions, no reply box; Add a reply opens it', () => {
    window.history.replaceState(null, '', '/discuss/12?page=1&posted=k1#reply-3')
    render(<ReplyArea postedId="k1" {...props} />)

    expect(screen.getByRole('status').textContent).toBe('Your post is up.')
    expect(screen.getByRole('status').className).toBe('inline-success')
    expect(screen.getByRole('link', { name: 'Back to discussions' }).getAttribute('href')).toBe(
      '/discuss',
    )
    expect(replyBox()).toBeNull()
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      '/discuss/12?page=1#reply-3',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Add a reply' }))
    expect(replyBox()!.getAttribute('data-autofocus')).toBe('true')
    expect(confirmation()).toBeNull()
  })

  it('opened any other way: the reply box, no confirmation, and the address left alone', () => {
    window.history.replaceState(null, '', '/discuss/12')
    render(<ReplyArea postedId={null} {...props} />)

    expect(replyBox()!.getAttribute('data-autofocus')).toBe('false')
    expect(confirmation()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add a reply' })).toBeNull()
    expect(window.location.pathname + window.location.search).toBe('/discuss/12')
  })

  // R1: post reply 51, then Previous to page 1 — the same component, now without the flag.
  it('a later render without the flag shows the reply box, whether or not the thread grew', () => {
    const view = render(<ReplyArea postedId="k1" {...props} joinedAtSeq={51} />)
    expect(confirmation()).not.toBeNull()
    view.rerender(<ReplyArea postedId={null} {...props} joinedAtSeq={51} />)
    expect(confirmation()).toBeNull()
    expect(replyBox()).not.toBeNull()

    view.rerender(<ReplyArea postedId="k2" {...props} joinedAtSeq={52} />)
    expect(confirmation()).not.toBeNull()
    view.rerender(<ReplyArea postedId={null} {...props} joinedAtSeq={53} />)
    expect(replyBox()).not.toBeNull()
  })

  it('a new post from the opened box shows the confirmation again', () => {
    const view = render(<ReplyArea postedId="k1" {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a reply' }))
    view.rerender(<ReplyArea postedId="k1" {...props} joinedAtSeq={4} />)
    expect(replyBox(), 'the same post: the box stays open').not.toBeNull()
    view.rerender(<ReplyArea postedId="k2" {...props} joinedAtSeq={4} />)
    expect(confirmation()).not.toBeNull()
    expect(replyBox()).toBeNull()
  })

  // R2: a refresh (a pin, Back, a moderation action) brings in someone else's reply while you type.
  it('keeps an unfinished draft when a refresh brings in new replies', () => {
    const view = render(<ReplyArea postedId={null} {...props} joinedAtSeq={3} />)
    typeDraft('Half a thought')
    view.rerender(<ReplyArea postedId={null} {...props} joinedAtSeq={4} />)
    view.rerender(<ReplyArea postedId={null} {...props} joinedAtSeq={9} />)
    expect(replyBox()!.value).toBe('Half a thought')
  })

  it('keeps a draft written after Add a reply when the refresh no longer carries the flag', () => {
    const view = render(<ReplyArea postedId="k1" {...props} joinedAtSeq={3} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add a reply' }))
    typeDraft('More to say')
    view.rerender(<ReplyArea postedId={null} {...props} joinedAtSeq={5} />)
    expect(replyBox()!.value).toBe('More to say')
    view.rerender(<ReplyArea postedId="k1" {...props} joinedAtSeq={6} />)
    expect(replyBox()!.value).toBe('More to say')
  })
})
