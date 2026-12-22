// @vitest-environment jsdom
/**
 * Access for a person who has not signed in yet (issue 981).
 *
 * Their first sign-in is pending, so the Access grid, the Site administrator checkbox and Save access
 * are not shown at all: one notice takes their place, with the New sign-in code button. Switched-off
 * menus looked like working ones in Safari. Once they have signed in, the grid is shown as before.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { UserAccessForm, type AccessGrid } from '@/components/Manage/UserAccessForm'
import type { UserSearchDocument } from '@/lib/userSearchContract'

const grid: AccessGrid = {
  rows: [{ id: 1, name: 'Biology', cells: { 12: { id: 10 } } }],
  columns: [{ grade: 12 }],
  administrators: {},
}

const teacher = (firstSignInPending: boolean | null): UserSearchDocument => ({
  id: 7,
  name: 'Pat Omondi',
  email: 'pat@example.com',
  type: 'Teacher',
  verified: true,
  signInDisabled: false,
  firstSignInPending,
  siteAdmin: false,
  grants: [],
  authoredVersions: 0,
  officialVersions: 0,
  updatedAt: '2026-12-19T00:00:00.000Z',
})

const renderForm = (user: UserSearchDocument, onNewSignInCode?: () => void) =>
  render(
    <UserAccessForm
      grid={grid}
      user={user}
      busy={false}
      onSave={vi.fn(async () => {})}
      onNewSignInCode={onNewSignInCode}
    />,
  )

afterEach(cleanup)

describe('UserAccessForm for a person who has not signed in yet', () => {
  it('shows one notice and no access menus, checkbox or Save access', () => {
    renderForm(teacher(true), vi.fn())

    expect(screen.getByText("Pat hasn't signed in yet.")).toBeTruthy()
    expect(
      screen.getByText(
        'Give them their sign-in code first. After they sign in and choose a password, you can give access here.',
      ),
    ).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save access' })).toBeNull()
  })

  it('offers New sign-in code in the notice and calls it when chosen', () => {
    const onNewSignInCode = vi.fn()
    renderForm(teacher(true), onNewSignInCode)

    fireEvent.click(screen.getByRole('button', { name: 'New sign-in code' }))
    expect(onNewSignInCode).toHaveBeenCalledTimes(1)
  })

  it('shows no New sign-in code button when the row cannot make one', () => {
    renderForm(teacher(true))

    expect(screen.queryByRole('button', { name: 'New sign-in code' })).toBeNull()
    expect(screen.getByText("Pat hasn't signed in yet.")).toBeTruthy()
  })
})

describe('UserAccessForm once the person has signed in or signed up', () => {
  it.each([
    ['approved after signing up (null)', null],
    ['signed in for the first time (false)', false],
  ])('shows the grid, checkbox and Save access for someone %s', (_label, firstSignInPending) => {
    renderForm(teacher(firstSignInPending), vi.fn())

    expect(screen.queryByText(/hasn't signed in yet/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'New sign-in code' })).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Biology, Grade 12' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: /^Site administrator/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save access' })).toBeTruthy()
  })

  it('shows a short phone label for the saved role and updates it as the choice changes', () => {
    renderForm({
      ...teacher(false),
      grants: [{ subjectGradeId: 10, subjectGradeLabel: 'Biology Grade 12', role: 'subjectAdmin' }],
    })

    const menu = screen.getByRole('combobox', { name: 'Biology, Grade 12' })
    expect(screen.getByText('Admin', { exact: true }).classList.contains('phone-only')).toBe(true)
    fireEvent.change(menu, { target: { value: 'editor' } })
    expect(screen.getByText('Edit', { exact: true }).classList.contains('phone-only')).toBe(true)
    fireEvent.change(menu, { target: { value: '' } })
    expect(menu.parentElement?.querySelector('.phone-only')?.textContent).toBe('–')
  })
})
