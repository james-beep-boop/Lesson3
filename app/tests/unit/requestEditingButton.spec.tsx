// @vitest-environment jsdom
/**
 * Issue 729: a teacher who already has a pending editing access request for the plan's subject-grade
 * sees "Editing access requested". Without a pending request, the footer offers to ask.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import RequestEditingButton from '@/components/RequestEditingButton'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Request editing access on the lesson page', () => {
  it('shows "Editing access requested" while a request is pending, and sends nothing', () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    render(<RequestEditingButton planId={4} requested />)
    expect(screen.getByRole('status').textContent).toBe('Editing access requested')
    expect(screen.queryByRole('button')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([undefined, false])(
    'offers the footer action when nothing is pending (requested: %s)',
    (r) => {
      render(<RequestEditingButton planId={4} requested={r} />)
      const button = screen.getByRole('button', { name: 'Ask for editing access' })
      expect((button as HTMLButtonElement).disabled).toBe(false)
      expect(screen.queryByText('Editing access requested')).toBeNull()
    },
  )

  it('posts the request once and replaces the footer action with the pending message', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    render(<RequestEditingButton planId={4} />)
    expect(screen.getByText('Want to help improve this lesson plan?')).toBeTruthy()
    const action = screen.getByRole('button', { name: 'Ask for editing access' })
    fireEvent.click(action)
    expect((action as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(action)
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/lesson-plans/4/request-editing', {
      method: 'POST',
      credentials: 'same-origin',
    })
    expect((await screen.findByText('Editing access requested')).className).toBe('inline-success')
    expect(screen.queryByRole('button')).toBeNull()
  })
})
