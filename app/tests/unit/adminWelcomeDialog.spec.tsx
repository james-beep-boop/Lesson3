// @vitest-environment jsdom
/**
 * The administrator welcome dialog.
 *
 * The first Site administrator welcome is a short introduction: seven plain labels, no checkboxes,
 * no read count, and "Go to Manage" available at once. The subject-grade welcome keeps its checkboxes
 * and its gate, which these tests pin so the simplification does not reach it.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetchMock = vi.fn(async () => Response.json({ ok: true }))
const replace = vi.fn()
const realLocation = window.location

const AdminWelcomeDialog = (await import('@/components/WelcomeDialog/AdminWelcomeDialog')).default
const { manageStepHref } = await import('@/lib/gettingStarted')

const LABELS = [
  'Create a second Site admin',
  'Check that backups are running',
  'Set the school name',
  'Upload the ARES files',
  'Test Word and PDF downloads',
  'Add your teachers',
  'Assign subject-grade admins',
]
const site = { kind: 'site', facts: {} } as const
const grant = { subjectGradeId: 5, grantedAt: '2026-12-02T08:00:00.000Z' }
const subject = { kind: 'subject', grant, title: 'Mathematics, Grade 10' } as const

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

describe('first Site administrator welcome', () => {
  it('introduces the seven steps as plain labels, with no checkboxes or read count', () => {
    render(<AdminWelcomeDialog name="Amina" welcome={site} />)
    expect(screen.getByRole('dialog', { name: 'Welcome, Amina!' })).toBeTruthy()
    const items = within(screen.getByRole('list')).getAllByRole('listitem')
    expect(items.map((item) => item.textContent)).toEqual(LABELS)
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryByText(/read or done/)).toBeNull()
    expect(screen.queryByText(/Done:/)).toBeNull()
  })

  it('makes Go to Manage available at once and opens Manage at the top', async () => {
    render(<AdminWelcomeDialog name="Amina" welcome={site} />)
    const go = screen.getByRole('button', { name: 'Go to Manage' }) as HTMLButtonElement
    expect(go.disabled).toBe(false)

    fireEvent.click(go)

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/admin'))
    expect(manageStepHref()).toBe('/admin')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/getting-started/read-site',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('keeps Remind me next time, which closes the dialog without navigating', async () => {
    render(<AdminWelcomeDialog name="Amina" welcome={site} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remind me next time' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/getting-started/remind',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(replace).not.toHaveBeenCalled()
  })
})

describe('subject-grade administrator welcome', () => {
  it('keeps its three checkboxes, and Go to Roles & Access waits until all are ticked', async () => {
    render(<AdminWelcomeDialog name="Amina" welcome={subject} />)
    expect(
      screen.getByRole('dialog', { name: 'You now look after Mathematics, Grade 10' }),
    ).toBeTruthy()
    const go = screen.getByRole('button', { name: 'Go to Roles & Access' }) as HTMLButtonElement
    expect(go.disabled).toBe(true)

    const boxes = screen.getAllByRole('checkbox')
    expect(boxes).toHaveLength(3)
    fireEvent.click(boxes[0])
    fireEvent.click(boxes[1])
    expect(go.disabled).toBe(true)
    fireEvent.click(boxes[2])
    expect(go.disabled).toBe(false)

    fireEvent.click(go)

    await waitFor(() => expect(replace).toHaveBeenCalledWith(manageStepHref('users.access')))
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/getting-started/read-grant',
      expect.objectContaining({ body: JSON.stringify(grant) }),
    )
  })
})
