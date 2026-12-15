// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const refresh = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('@payloadcms/ui', () => ({
  useConfig: () => ({ config: { routes: { api: '/api' } } }),
  Button: ({
    children,
    buttonStyle: _style,
    size: _size,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { buttonStyle?: string; size?: string }) => (
    <button {...props}>{children}</button>
  ),
}))

import { TermDatesPanel } from '../../src/components/Manage/TermDatesPanel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const UPDATED = '2026-12-14T01:00:00.000Z'
const early = { year: 2027, term: 1, start: '2027-01-04', end: '2027-03-26' }

describe('Manage → Term dates', () => {
  it('shows the dates in use, where they came from, and which terms can still change', () => {
    render(<TermDatesPanel corrections={[early]} updatedAt={UPDATED} today="2026-12-14" />)
    expect(screen.getByText('Today is in the holiday after Term 3, 2026.')).toBeTruthy()
    const y2026 = screen.getByRole('region', { name: 'Terms in 2026' })
    expect(
      within(y2026).getByText(
        'From Ministry of Education circular MOE.HQS/3/13/3/VOL I of 9 October 2025.',
      ),
    ).toBeTruthy()
    expect(within(y2026).getAllByText(/This term has ended/)).toHaveLength(3)
    expect(within(y2026).queryByRole('button', { name: /Change/ })).toBeNull()

    const y2027 = screen.getByRole('region', { name: 'Terms in 2027' })
    expect(within(y2027).getByText(/VOL III of 19 October 2026/)).toBeTruthy()
    const term1 = within(y2027).getAllByRole('listitem')[0]!
    expect(term1.textContent).toContain('Term 1: Mon 4 Jan to Fri 26 Mar')
    expect(term1.textContent).toContain(
      'Changed by this school. Ministry dates: Mon 4 Jan to Fri 2 Apr.',
    )
    expect(within(y2027).getAllByRole('button', { name: /^Change Term/ })).toHaveLength(3)
  })

  it('keeps the first day of a term that has started, and lets a term to come move it', () => {
    render(<TermDatesPanel corrections={[]} updatedAt={UPDATED} today="2027-01-08" />)
    fireEvent.click(screen.getByRole('button', { name: 'Change Term 1, 2027' }))
    const running = screen.getByRole('form', { name: 'Change Term 1, 2027' })
    expect((within(running).getByLabelText('First day') as HTMLInputElement).disabled).toBe(true)
    expect((within(running).getByLabelText('Last day') as HTMLInputElement).disabled).toBe(false)
    expect(within(running).getByText(/only its last day can change/)).toBeTruthy()
    fireEvent.click(within(running).getByRole('button', { name: 'Cancel' }))

    fireEvent.click(screen.getByRole('button', { name: 'Change Term 2, 2027' }))
    const toCome = screen.getByRole('form', { name: 'Change Term 2, 2027' })
    expect((within(toCome).getByLabelText('First day') as HTMLInputElement).disabled).toBe(false)
    expect(within(toCome).queryByText(/only its last day can change/)).toBeNull()
  })

  it('says when no dates cover today', () => {
    render(<TermDatesPanel corrections={[]} updatedAt={UPDATED} today="2028-02-01" />)
    expect(screen.getByText('Term dates not set for today.')).toBeTruthy()
  })

  it('saves a change through the password-confirmed Save, keeping the other corrections', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    render(<TermDatesPanel corrections={[early]} updatedAt={UPDATED} today="2026-12-14" />)
    fireEvent.click(screen.getByRole('button', { name: 'Change Term 3, 2027' }))
    const form = screen.getByRole('form', { name: 'Change Term 3, 2027' })
    fireEvent.change(within(form).getByLabelText('Last day'), { target: { value: '2027-10-29' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    const dialog = screen.getByRole('dialog', { name: 'Save term dates' })
    expect(within(dialog).getByText('Term 3, 2027 becomes Mon 30 Aug to Fri 29 Oct.')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('Your password'), { target: { value: 'pw' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save term dates' }))
    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(fetch).toHaveBeenCalledWith('/api/globals/system-settings/save', expect.anything())
    const body = JSON.parse(
      (fetch.mock.calls[0] as unknown as [string, RequestInit])[1]!.body as string,
    )
    expect(body).toEqual({
      changes: {
        termCorrections: [early, { year: 2027, term: 3, start: '2027-08-30', end: '2027-10-29' }],
      },
      password: 'pw',
      expectedUpdatedAt: UPDATED,
    })
    expect(screen.getByText('Saved. Term 3, 2027 becomes Mon 30 Aug to Fri 29 Oct.')).toBeTruthy()
  })

  it('puts the Ministry dates back by removing the correction, and shows a refusal', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ errors: [{ message: 'That password is not correct.' }] }), {
          status: 401,
        }),
    )
    vi.stubGlobal('fetch', fetch)
    render(<TermDatesPanel corrections={[early]} updatedAt={UPDATED} today="2026-12-14" />)
    fireEvent.click(screen.getByRole('button', { name: 'Change Term 1, 2027' }))
    fireEvent.click(screen.getByRole('button', { name: 'Use the Ministry dates' }))
    const dialog = screen.getByRole('dialog', { name: 'Save term dates' })
    expect(
      within(dialog).getByText(
        'Term 1, 2027 goes back to the Ministry dates: Mon 4 Jan to Fri 2 Apr.',
      ),
    ).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('Your password'), { target: { value: 'x' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save term dates' }))
    await waitFor(() =>
      expect(within(dialog).getByRole('alert').textContent).toBe('That password is not correct.'),
    )
    const body = JSON.parse(
      (fetch.mock.calls[0] as unknown as [string, RequestInit])[1]!.body as string,
    )
    expect(body.changes).toEqual({ termCorrections: [] })
    expect(refresh).not.toHaveBeenCalled()
  })
})
