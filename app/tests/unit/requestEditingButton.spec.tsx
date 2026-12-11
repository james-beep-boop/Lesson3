// @vitest-environment jsdom
/**
 * Issue 729: a teacher who already has a pending editing access request for the plan's subject-grade
 * sees a disabled "Editing access requested", not the button that would message the administrators
 * again. Without one (none asked, or the request was decided) the button is offered.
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
  it('shows a disabled "Editing access requested" while a request is pending, and sends nothing', () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    render(<RequestEditingButton planId={4} requested />)
    const shown = screen.getByRole('button', { name: 'Editing access requested' })
    expect((shown as HTMLButtonElement).disabled).toBe(true)
    // Phones in portrait drop it with the button it replaces.
    expect(shown.classList.contains('request-editing-btn')).toBe(true)
    expect(screen.queryByRole('button', { name: 'Request editing access' })).toBeNull()
    fireEvent.click(shown)
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([undefined, false])('offers the button when nothing is pending (requested: %s)', (r) => {
    render(<RequestEditingButton planId={4} requested={r} />)
    const button = screen.getByRole('button', { name: 'Request editing access' })
    expect((button as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByText('Editing access requested')).toBeNull()
  })
})
