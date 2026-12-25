// @vitest-environment jsdom
/**
 * The Users list must never strand itself on a page past the end (#415 review).
 *
 * With 21 accounts awaiting approval, page 2 holds one. Approving it leaves 20 — one page — and the
 * reload of page 2 returns no rows. Shown as-is, that read "No accounts are waiting for approval" and
 * hid the pagination, while 20 accounts still waited on page 1. The list now moves to the last real
 * page instead. The same applies to deleting the last account on a last page.
 */
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const refresh = vi.hoisted(() => vi.fn())
const jump = vi.hoisted(() => ({ target: null as string | null, consume: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('@/components/Manage/Accordion', () => ({
  usePanelOpen: () => true,
  usePanelJump: () => vi.fn(),
  useJumpTarget: () => jump,
}))

import { pageWithinRange, UsersPanel } from '@/components/Manage/UsersPanel'
import type { AccessGrid } from '@/components/Manage/UserAccessForm'
import type { UserSearchDocument, UserSearchResponse } from '@/lib/userSearchContract'

const emptyGrid: AccessGrid = { rows: [], columns: [], administrators: {} }

const account = (id: number): UserSearchDocument => ({
  id,
  name: `Teacher ${id}`,
  email: `teacher${id}@example.com`,
  type: 'Teacher',
  verified: false,
  signInDisabled: false,
  firstSignInPending: null,
  siteAdmin: false,
  grants: [],
  authoredVersions: 0,
  officialVersions: 0,
  updatedAt: '2026-10-19T00:00:00.000Z',
})

const page = (n: number, ids: number[], totalDocs: number): UserSearchResponse => {
  const totalPages = Math.ceil(totalDocs / 20)
  return {
    docs: ids.map(account),
    hasNextPage: n < totalPages,
    hasPrevPage: n > 1 && totalDocs > 0,
    limit: 20,
    page: n,
    totalDocs,
    totalPages,
  }
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

describe('pageWithinRange', () => {
  it('moves an empty page past the end to the last real page', () => {
    expect(pageWithinRange(page(2, [], 20))).toBe(1)
    expect(pageWithinRange(page(5, [], 41))).toBe(3)
  })

  it('leaves real pages, and an empty list, alone', () => {
    expect(pageWithinRange(page(2, [21], 21))).toBeNull()
    expect(pageWithinRange(page(1, range(1, 20), 20))).toBeNull()
    expect(pageWithinRange(page(1, [], 0))).toBeNull()
  })
})

describe('approving the only account on the last page', () => {
  let pending: number[]

  beforeEach(() => {
    pending = range(1, 21)
    refresh.mockClear()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://localhost')
        if (init?.method === 'PATCH') {
          const id = Number(url.pathname.split('/').pop())
          pending = pending.filter((value) => value !== id)
          return Response.json({ doc: { id } })
        }
        const n = Number(url.searchParams.get('page') ?? '1')
        return Response.json(page(n, pending.slice((n - 1) * 20, n * 20), pending.length))
      }),
    )
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('returns to the remaining accounts instead of claiming the queue is empty', async () => {
    render(<UsersPanel accessGrid={emptyGrid} emailEnabled={false} initialStatus="awaiting" />)
    await screen.findByText('Teacher 1')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByText('Teacher 21')

    fireEvent.click(screen.getByText('Teacher 21'))
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))

    // The 20 still waiting are shown again, on what is now the only page.
    await screen.findByText('Teacher 1')
    await waitFor(() => expect(screen.queryByText('Teacher 21')).toBeNull())
    expect(screen.queryByText('No accounts are waiting for approval.')).toBeNull()
    // Approving also refreshes the server-rendered pending list, notice and Manage badge.
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(screen.getAllByRole('button', { name: /^Teacher \d+/ })).toHaveLength(20)
    // Renders two pages of accounts and waits on each. The default 5 seconds timed out once on a loaded CI run.
  }, 15000)
})

describe('the status beside a name', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it.each([
    ['an older account', { firstSignInPending: null }, 'Teacher · Ready to use'],
    ['a finished sign-in code', { firstSignInPending: false }, 'Teacher · Ready to use'],
    ['an unused sign-in code', { firstSignInPending: true }, 'Teacher · Has not signed in'],
    ['an older disabled account', { signInDisabled: true }, 'Teacher · Sign-in disabled'],
    ['an older account not approved yet', { verified: false }, 'Teacher · Awaiting approval'],
  ])('is shown for %s', async (_label, changes, status) => {
    const user = { ...account(1), verified: true, ...changes }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ...page(1, [1], 1), docs: [user] })),
    )
    render(<UsersPanel accessGrid={emptyGrid} />)
    const row = await screen.findByRole('button', { name: /^Teacher 1/ })
    expect(row.querySelector('.lp-users__summary-meta')?.textContent).toBe(status)
  })
})

describe('saving a person’s access', () => {
  const grid: AccessGrid = {
    rows: [{ id: 1, name: 'Biology', cells: { 10: { id: 10 }, 11: { id: 11 }, 12: { id: 12 } } }],
    columns: [{ grade: 10 }, { grade: 11 }, { grade: 12 }],
    administrators: {},
  }
  const initialUpdatedAt = '2026-10-19T00:00:00.000Z'
  const nextUpdatedAt = '2026-10-19T00:00:01.000Z'
  const grant = (subjectGradeId: number): UserSearchDocument['grants'][number] => ({
    role: 'editor',
    subjectGradeId,
    subjectGradeLabel: `Biology Grade ${subjectGradeId}`,
  })

  beforeEach(() => {
    refresh.mockClear()
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('explains locked cells and removes site administration before saving subject access', async () => {
    const user = { ...account(1), verified: true, siteAdmin: true }
    const writes: [string, unknown][] = []
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return Response.json({ ...page(1, [1], 1), docs: [user] })
        writes.push([input, JSON.parse(String(init.body))])
        if (input.endsWith('/set-site-admin')) return Response.json({ updatedAt: nextUpdatedAt })
        return Response.json({ updatedAt: '2026-10-19T00:00:02.000Z' })
      }),
    )

    render(<UsersPanel accessGrid={grid} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Teacher 1/ }))
    const grade10 = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Biology, Grade 10' })
    expect(grade10.disabled).toBe(true)
    expect(
      screen.getByText(
        'Untick Site administrator to set access for individual subjects and grades.',
      ),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: /^Site administrator/ }))
    expect(grade10.disabled).toBe(false)
    fireEvent.change(grade10, { target: { value: 'editor' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save access' }))

    await waitFor(() => expect(refresh).toHaveBeenCalled())
    expect(writes).toEqual([
      ['/api/users/1/set-site-admin', { enabled: false, expectedUpdatedAt: initialUpdatedAt }],
      ['/api/users/1/assign-editor', { subjectGradeId: 10, expectedUpdatedAt: nextUpdatedAt }],
    ])
  })

  it('promotes in one request, uses the latest timestamp, stops after a refusal, and shows the changes that saved', async () => {
    const savedUser = { ...account(1), verified: true, grants: [grant(10)] }
    const writes: [string, unknown][] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return Response.json({ ...page(1, [1], 1), docs: [savedUser] })
        writes.push([input, JSON.parse(String(init.body))])
        if (input.endsWith('/assign-subject-admin')) {
          savedUser.grants = [
            { role: 'subjectAdmin', subjectGradeId: 10, subjectGradeLabel: 'Biology Grade 10' },
          ]
          savedUser.updatedAt = nextUpdatedAt
          return Response.json({ ok: true, updatedAt: nextUpdatedAt })
        }
        return Response.json(
          { errors: [{ message: 'Another administrator changed this account.' }] },
          { status: 409 },
        )
      }),
    )

    render(<UsersPanel accessGrid={grid} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Teacher 1/ }))
    const grade10 = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Biology, Grade 10' })
    const grade12 = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Biology, Grade 12' })
    expect(grade10.value).toBe('editor')
    fireEvent.change(grade10, { target: { value: 'subjectAdmin' } })
    fireEvent.change(grade12, { target: { value: 'editor' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save access' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Another administrator changed this account.',
    )
    // Promotion is the appointment alone, with no unassign-editor first. The next change then
    // uses the timestamp the appointment returned.
    expect(writes).toEqual([
      [
        '/api/users/1/assign-subject-admin',
        { subjectGradeId: 10, expectedUpdatedAt: initialUpdatedAt },
      ],
      ['/api/users/1/assign-editor', { subjectGradeId: 12, expectedUpdatedAt: nextUpdatedAt }],
    ])
    expect(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Biology, Grade 10' }).value,
    ).toBe('subjectAdmin')
    expect(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Biology, Grade 12' }).value,
    ).toBe('')
  })

  it('keeps editing access when the appointment is refused', async () => {
    const savedUser = { ...account(1), verified: true, grants: [grant(10)] }
    const writes: [string, unknown][] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return Response.json({ ...page(1, [1], 1), docs: [savedUser] })
        writes.push([input, JSON.parse(String(init.body))])
        return Response.json(
          { errors: [{ message: 'Another administrator changed this account.' }] },
          { status: 409 },
        )
      }),
    )

    render(<UsersPanel accessGrid={grid} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Teacher 1/ }))
    fireEvent.change(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Biology, Grade 10' }),
      { target: { value: 'subjectAdmin' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save access' }))

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Another administrator changed this account.',
    )
    // The refused appointment was the only request, so nothing removed the editing access first.
    expect(writes).toEqual([
      [
        '/api/users/1/assign-subject-admin',
        { subjectGradeId: 10, expectedUpdatedAt: initialUpdatedAt },
      ],
    ])
    expect(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Biology, Grade 10' }).value,
    ).toBe('editor')
  })

  it('still demotes an administrator to editing access in two requests', async () => {
    const savedUser = {
      ...account(1),
      verified: true,
      grants: [
        {
          role: 'subjectAdmin' as const,
          subjectGradeId: 10,
          subjectGradeLabel: 'Biology Grade 10',
        },
      ],
    }
    const writes: [string, unknown][] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return Response.json({ ...page(1, [1], 1), docs: [savedUser] })
        writes.push([input, JSON.parse(String(init.body))])
        if (input.endsWith('/unassign-subject-admin')) {
          savedUser.grants = []
          savedUser.updatedAt = nextUpdatedAt
          return Response.json({ ok: true, updatedAt: nextUpdatedAt })
        }
        return Response.json({ ok: true, updatedAt: '2026-10-19T00:00:02.000Z' })
      }),
    )

    render(<UsersPanel accessGrid={grid} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Teacher 1/ }))
    fireEvent.change(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Biology, Grade 10' }),
      { target: { value: 'editor' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save access' }))

    await waitFor(() => expect(writes).toHaveLength(2))
    expect(writes).toEqual([
      [
        '/api/users/1/unassign-subject-admin',
        { subjectGradeId: 10, expectedUpdatedAt: initialUpdatedAt },
      ],
      ['/api/users/1/assign-editor', { subjectGradeId: 10, expectedUpdatedAt: nextUpdatedAt }],
    ])
  })
})

// Issue 1141: a name in Roles & Access links to `?at=user-…`.
describe('a link to one person', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    jump.target = null
    jump.consume.mockClear()
  })

  it('searches for them, then opens and focuses their row', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    jump.target = 'user-30'
    const searches: URLSearchParams[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        searches.push(new URL(input, 'http://localhost').searchParams)
        return Response.json(page(1, [30], 1))
      }),
    )
    render(
      <UsersPanel
        accessGrid={emptyGrid}
        initialStatus="awaiting"
        people={[account(3), account(30)].map(({ id, name, email, updatedAt }) => ({
          id,
          name,
          email,
          updatedAt,
        }))}
      />,
    )
    const row = await screen.findByRole('button', { name: /^Teacher 30/ })
    expect(row.getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(row))
    expect(scrollIntoView).toHaveBeenCalled()
    expect(jump.consume).toHaveBeenCalledWith('user-30')
    // One request, already for that person among all accounts.
    expect(searches.map(String)).toEqual(['page=1&limit=20&q=teacher30%40example.com'])
  })

  // The search refuses more than 120 characters, but an email address may have up to 254.
  it.each([120, 121, 130, 254])('finds someone whose address has %i characters', async (length) => {
    Element.prototype.scrollIntoView = vi.fn()
    jump.target = 'user-30'
    const email = `teacher30@${'long-school-name.'.repeat(20)}`.slice(0, length - 4) + '.com'
    const person = { ...account(30), email }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const q = new URL(input, 'http://localhost').searchParams.get('q')!
        if (q.length > 120) return Response.json({}, { status: 400 })
        return Response.json({ ...page(1, [30], 1), docs: email.includes(q) ? [person] : [] })
      }),
    )
    render(<UsersPanel accessGrid={emptyGrid} people={[person]} />)
    const row = await screen.findByRole('button', { name: /^Teacher 30/ })
    await waitFor(() => expect(document.activeElement).toBe(row))
  })
})
