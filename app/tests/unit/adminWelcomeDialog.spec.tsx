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
  'Add a second Site administrator',
  'Check that backups are running',
  'Set the school name',
  'Upload lesson plans, presentations and documents',
  'Test Word and PDF downloads',
  'Add your teachers',
  'Assign subject-grade admins',
]
const site = { kind: 'site', facts: {} } as const
const grant = { subjectGradeId: 5, grantedAt: '2026-12-02T08:00:00.000Z' }
const subject = { kind: 'subject' as const, grants: [{ ...grant, title: 'Mathematics, Grade 10' }] }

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
    expect(screen.getByRole('dialog', { name: 'Welcome to Content Manager, Amina!' })).toBeTruthy()
    expect(
      screen.getByText('These 7 steps get your site ready. Manage shows your progress.'),
    ).toBeTruthy()
    const items = within(screen.getByRole('list')).getAllByRole('listitem')
    expect(items.map((item) => item.textContent)).toEqual(LABELS)
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryByText(/read or done/)).toBeNull()
    expect(screen.queryByText(/Done:/)).toBeNull()
  })

  it('introduces only the three remaining steps after school setup', () => {
    render(<AdminWelcomeDialog name="Amina" welcome={{ ...site, setupFinished: true }} />)
    expect(
      screen.getByText('These 3 steps finish getting your site ready. Manage shows your progress.'),
    ).toBeTruthy()
    expect(
      within(screen.getByRole('list'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Add a second Site administrator',
      'Test Word and PDF downloads',
      'Assign subject-grade admins',
    ])
    expect(screen.queryByText(/seven/)).toBeNull()
  })

  it('makes Go to Manage available at once and opens Manage at the top', async () => {
    render(<AdminWelcomeDialog name="Amina" welcome={site} />)
    const go = screen.getByRole('button', { name: 'Go to Manage' }) as HTMLButtonElement
    expect(go.disabled).toBe(false)

    fireEvent.click(go)

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/manage'))
    expect(manageStepHref()).toBe('/manage')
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
  it('gives each step its new note, with the first step split into two separate lines', () => {
    render(<AdminWelcomeDialog name="Amina" welcome={subject} />)
    const notesByStep = screen.getAllByRole('checkbox').map((box) =>
      Array.from(box.closest('label')!.querySelectorAll('small'), (line) => ({
        tag: line.tagName,
        text: line.textContent,
      })),
    )
    expect(notesByStep).toEqual([
      [
        { tag: 'SMALL', text: 'Use Manage → Roles & Access.' },
        { tag: 'SMALL', text: 'Everyone else can still read and download lessons.' },
      ],
      [
        {
          tag: 'SMALL',
          text: 'Teachers download the Official version. After teachers edit lessons, only you can designate a newly edited version as the official one.',
        },
      ],
      [
        {
          tag: 'SMALL',
          text: 'Teachers will ask you for editing access by messaging you. A blue number at the top right of the page next to your profile icon notifies you of a new message. Be sure to check them.',
        },
      ],
      [
        {
          tag: 'SMALL',
          text: 'Open Manage → Usage to see what teachers open and download, and which lessons had no lesson plan or lesson file downloaded or emailed in the period you choose.',
        },
      ],
    ])
    expect(screen.getAllByRole('checkbox').map((box) => box.closest('label')!.textContent)).toEqual(
      [
        expect.stringMatching(/^Give editing access to teachers who will adapt lessons/),
        expect.stringMatching(/^Choose which version of each lesson is Official/),
        expect.stringMatching(/^Watch your messages/),
        expect.stringMatching(/^See how your lessons are used/),
      ],
    )
  })

  it('lists all grants in one four-step checklist and acknowledges them together', async () => {
    const second = { ...grant, subjectGradeId: 6 }
    render(
      <AdminWelcomeDialog
        name="Amina"
        welcome={{
          ...subject,
          grants: [...subject.grants, { ...second, title: 'Biology, Grade 11' }],
        }}
      />,
    )
    const dialog = screen.getByRole('dialog', {
      name: 'You now look after these subjects and grades',
    })
    expect(within(dialog).getByText('Mathematics, Grade 10')).toBeTruthy()
    expect(within(dialog).getByText('Biology, Grade 11')).toBeTruthy()
    const go = screen.getByRole('button', { name: 'Go to Roles & Access' }) as HTMLButtonElement
    expect(go.disabled).toBe(true)

    const boxes = screen.getAllByRole('checkbox')
    expect(boxes).toHaveLength(4)
    fireEvent.click(boxes[0])
    fireEvent.click(boxes[1])
    fireEvent.click(boxes[2])
    expect(go.disabled).toBe(true)
    fireEvent.click(boxes[3])
    expect(go.disabled).toBe(false)

    fireEvent.click(go)

    await waitFor(() => expect(replace).toHaveBeenCalledWith(manageStepHref('users.access')))
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/getting-started/read-grant',
      expect.objectContaining({ body: JSON.stringify({ grants: [grant, second] }) }),
    )
  })
})
