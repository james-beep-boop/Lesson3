// @vitest-environment jsdom
/**
 * The foot of a thread page straight after posting (issue 755): a confirmation with Back to discussions
 * and Add a reply instead of an open reply box, and the just-posted flag taken out of the address bar so
 * a reload opens the thread as usual.
 */
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('../../src/components/Discussions/ReplyComposer', () => ({
  default: ({ autoFocus }: { autoFocus?: boolean }) => (
    <textarea aria-label="Reply" data-autofocus={String(!!autoFocus)} />
  ),
}))
import ReplyArea from '../../src/components/Discussions/ReplyArea'

const props = { authorId: 1, topicId: 12, joinedAtSeq: 3 }

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('ReplyArea', () => {
  it('just after posting: confirmation, Back to discussions, no reply box; Add a reply opens it', () => {
    window.history.replaceState(null, '', '/discuss/12?page=1&posted=1#reply-3')
    render(<ReplyArea justPosted {...props} />)

    expect(screen.getByRole('status').textContent).toBe('Your post is up.')
    expect(screen.getByRole('link', { name: 'Back to discussions' }).getAttribute('href')).toBe(
      '/discuss',
    )
    expect(screen.queryByLabelText('Reply')).toBeNull()
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      '/discuss/12?page=1#reply-3',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Add a reply' }))
    expect(screen.getByLabelText('Reply').getAttribute('data-autofocus')).toBe('true')
    expect(screen.queryByText('Your post is up.')).toBeNull()
  })

  it('opened any other way: the reply box, no confirmation, and the address left alone', () => {
    window.history.replaceState(null, '', '/discuss/12')
    render(<ReplyArea justPosted={false} {...props} />)

    expect(screen.getByLabelText('Reply').getAttribute('data-autofocus')).toBe('false')
    expect(screen.queryByText('Your post is up.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add a reply' })).toBeNull()
    expect(window.location.pathname + window.location.search).toBe('/discuss/12')
  })
})
