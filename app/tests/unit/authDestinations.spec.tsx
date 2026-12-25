// @vitest-environment jsdom
import { readFileSync } from 'node:fs'

import React from 'react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { FirstSignInForm } from '@/app/(frontend)/first-sign-in/FirstSignInForm'
import { AuthPanel } from '@/app/(frontend)/login/AuthPanel'
import { afterSignInHref } from '@/app/(frontend)/login/LoginForm'
import { InitialPasswordForm } from '@/app/(password-change)/choose-password/InitialPasswordForm'
import { CLASSROOM_MANAGER_HOP, CLASSROOM_TICK_STORAGE_KEY } from '@/lib/classroomManager'
import { CLASSROOM_APP_NAME, PRODUCT_NAME } from '@/lib/productName'
import { ACCOUNT_DISABLED_CODE } from '@/errors/AccountDisabled'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

const original = window.location
const replace = vi.fn()
const fetchMock = vi.fn()
const contentReturn = '/login?next=%2Flessons%2F5'
const classroomGrid = `/what-i-teach?first=1&next=${encodeURIComponent(CLASSROOM_MANAGER_HOP)}`

beforeEach(() => {
  replace.mockReset()
  fetchMock.mockReset().mockImplementation(async () => Response.json({ user: { id: 1 } }))
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...original, replace },
  })
  vi.stubGlobal('fetch', fetchMock)
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'location', { configurable: true, value: original })
  window.localStorage.clear()
})

/** The button rules of the real stylesheet, on the page, so a test sees the colours a teacher sees. */
function loadButtonStyles() {
  const style = document.createElement('style')
  style.textContent = readFileSync('src/app/(frontend)/styles.css', 'utf8')
  document.head.append(style)
  onTestFinished(() => style.remove())
}

const button = (name: string) => screen.getByRole('button', { name })
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } })

function credentials() {
  type('Email', 'pat@example.test')
  type('Password', 'a-password')
}

/** jsdom does not perform the browser's implicit submit on Enter. The first submitter is the
 * HTML default button. The browser test presses Enter in the password field. */
function submitWithEnter(label = 'Password') {
  const form = screen.getByLabelText(label, { exact: true }).closest('form')!
  const submitter = form.querySelector<HTMLButtonElement>('button[type="submit"]')!
  expect(submitter.hidden).toBe(false)
  expect(submitter.classList.contains('visually-hidden')).toBe(true)
  expect(submitter.tabIndex).toBe(-1)
  expect(submitter.getAttribute('aria-hidden')).toBe('true')
  fireEvent(form, new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter }))
}

describe('sign-in destinations', () => {
  it.each([
    ['Sign in', <AuthPanel key="signin" classroomEnabled />],
    [
      'Choose your password',
      <InitialPasswordForm key="password" email="pat@example.test" classroomEnabled />,
    ],
    ['First sign-in', <FirstSignInForm key="first" classroomEnabled />],
  ])('%s: only the Content Manager button is green', (_page, form) => {
    loadButtonStyles()
    const { container } = render(form)
    expect(getComputedStyle(button(PRODUCT_NAME)).background).toBe('var(--app-green)')
    expect(getComputedStyle(button(CLASSROOM_APP_NAME)).background).toBe('var(--accent)')
    expect(container.querySelectorAll('.btn--content')).toHaveLength(1)
  })

  it('keeps the single Sign in button blue when Classroom Navigator is not installed', () => {
    loadButtonStyles()
    render(<AuthPanel />)
    expect(getComputedStyle(button('Sign in')).background).toBe('var(--accent)')
  })

  it.each([
    [CLASSROOM_APP_NAME, CLASSROOM_MANAGER_HOP, '1'],
    [PRODUCT_NAME, contentReturn, '0'],
  ])(
    'the %s button signs in, remembers the choice and opens its app',
    async (app, href, stored) => {
      render(<AuthPanel classroomEnabled classroomRequested next="/lessons/5" />)
      const group = screen.getByRole('group', { name: 'Sign in and go to:' })
      expect(Array.from(group.querySelectorAll('.btn'), (el) => el.textContent)).toEqual([
        CLASSROOM_APP_NAME,
        PRODUCT_NAME,
      ])
      expect(screen.queryByRole('checkbox')).toBeNull()
      credentials()
      fireEvent.click(button(app))
      expect(button('Signing in…').matches(':disabled')).toBe(true)
      expect(
        button(app === PRODUCT_NAME ? CLASSROOM_APP_NAME : PRODUCT_NAME).matches(':disabled'),
      ).toBe(true)
      await waitFor(() => expect(replace).toHaveBeenCalledWith(href))
      expect(window.localStorage.getItem(CLASSROOM_TICK_STORAGE_KEY)).toBe(stored)
    },
  )

  it('remembers the pressed button while the browser asks for missing credentials', () => {
    render(<AuthPanel classroomEnabled />)
    fireEvent.click(button(CLASSROOM_APP_NAME))
    expect(window.localStorage.getItem(CLASSROOM_TICK_STORAGE_KEY)).toBe('1')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    [null, false, contentReturn],
    ['0', false, contentReturn],
    ['1', false, CLASSROOM_MANAGER_HOP],
    ['0', true, CLASSROOM_MANAGER_HOP],
    [null, true, CLASSROOM_MANAGER_HOP],
  ])('Enter with remembered %s and then=classroom %s', async (stored, requested, href) => {
    if (stored !== null) window.localStorage.setItem(CLASSROOM_TICK_STORAGE_KEY, stored)
    render(<AuthPanel classroomEnabled classroomRequested={requested} next="/lessons/5" />)
    credentials()
    submitWithEnter()
    await waitFor(() => expect(replace).toHaveBeenCalledWith(href))
    expect(window.localStorage.getItem(CLASSROOM_TICK_STORAGE_KEY)).toBe(stored)
  })

  it.each([null, '0'])(
    'carries the visit’s Classroom Navigator choice to required password setup (stored %s)',
    async (stored) => {
      if (stored !== null) window.localStorage.setItem(CLASSROOM_TICK_STORAGE_KEY, stored)
      fetchMock.mockResolvedValueOnce(Response.json({ user: { id: 1, mustChangePassword: true } }))
      render(<AuthPanel classroomEnabled classroomRequested />)
      credentials()
      submitWithEnter()
      await waitFor(() => expect(replace).toHaveBeenCalledWith('/choose-password?then=classroom'))
      expect(window.localStorage.getItem(CLASSROOM_TICK_STORAGE_KEY)).toBe(stored)
    },
  )

  it('keeps the Content Manager route when chosen before required password setup', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ user: { id: 1, mustChangePassword: true } }))
    render(<AuthPanel classroomEnabled classroomRequested next="/lessons/5" />)
    credentials()
    fireEvent.click(button(PRODUCT_NAME))
    await waitFor(() => expect(replace).toHaveBeenCalledWith(contentReturn))
  })

  it('offers only Sign in while the setting is off', async () => {
    window.localStorage.setItem(CLASSROOM_TICK_STORAGE_KEY, '1')
    render(<AuthPanel classroomRequested next="/lessons/5" />)
    expect(screen.queryByRole('group', { name: 'Sign in and go to:' })).toBeNull()
    expect(screen.queryByRole('button', { name: CLASSROOM_APP_NAME })).toBeNull()
    expect(screen.queryByRole('button', { name: PRODUCT_NAME })).toBeNull()
    credentials()
    fireEvent.click(button('Sign in'))
    await waitFor(() => expect(replace).toHaveBeenCalledWith(contentReturn))
    expect(window.localStorage.getItem(CLASSROOM_TICK_STORAGE_KEY)).toBe('1')
  })

  it('uses only the fixed hop and checked sign-in return paths', () => {
    expect(afterSignInHref('/lessons/5', true)).toBe(CLASSROOM_MANAGER_HOP)
    expect(afterSignInHref('//evil.example', true)).toBe(CLASSROOM_MANAGER_HOP)
    expect(afterSignInHref('//evil.example', false)).toBe('/login')
    expect(afterSignInHref('https://evil.example/cbe/', false)).toBe('/login')
  })

  describe.each([CLASSROOM_APP_NAME, PRODUCT_NAME])('sign-in failures using %s', (app) => {
    it.each([
      [401, undefined, 'We couldn’t sign you in with that email and password.'],
      [403, undefined, 'This account is waiting for approval.'],
      [403, ACCOUNT_DISABLED_CODE, 'This account is disabled — contact an administrator.'],
    ])('shows the existing %i response and stays on the form', async (status, code, message) => {
      fetchMock.mockResolvedValueOnce(Response.json({ errors: [{ data: { code } }] }, { status }))
      render(<AuthPanel classroomEnabled />)
      credentials()
      fireEvent.click(button(app))
      expect((await screen.findByRole('alert')).textContent).toContain(message)
      expect(replace).not.toHaveBeenCalled()
    })
  })
})

describe('account setup destinations', () => {
  const cases = [
    [true, CLASSROOM_APP_NAME, classroomGrid, CLASSROOM_MANAGER_HOP],
    [true, PRODUCT_NAME, '/what-i-teach?first=1', '/login'],
    [false, '', '/what-i-teach?first=1', '/login'],
  ] as const

  it.each(cases)(
    'offers the right destinations on the sign-in code step (%s, %s)',
    async (enabled, app, grid) => {
      fetchMock.mockResolvedValueOnce(Response.json({ firstSignIn: { name: 'Pat Teacher' } }))
      render(<AuthPanel classroomEnabled={enabled} />)
      credentials()
      fireEvent.click(button(enabled ? CLASSROOM_APP_NAME : 'Sign in'))
      await screen.findByRole('heading', { name: 'Choose your password' })
      expect(replace).not.toHaveBeenCalled()
      expect(screen.queryByRole('checkbox')).toBeNull()
      expect(Boolean(screen.queryByRole('group', { name: 'Confirm and go to:' }))).toBe(enabled)
      type('New password', 'my-own-password')
      type('Confirm password', 'my-own-password')
      fireEvent.click(button(app || 'Save and sign in'))
      await waitFor(() => expect(replace).toHaveBeenCalledWith(grid))
    },
  )

  it.each(cases)(
    'offers the right destinations on First sign-in (%s, %s)',
    async (enabled, app, grid) => {
      render(<FirstSignInForm classroomEnabled={enabled} />)
      expect(Boolean(screen.queryByRole('group', { name: 'Confirm and go to:' }))).toBe(enabled)
      type('Name', 'Pat Teacher')
      credentials()
      type('Code', 'ABCD-2345')
      fireEvent.click(button(app || 'Confirm'))
      await waitFor(() => expect(replace).toHaveBeenCalledWith(grid))
      const [, request] = fetchMock.mock.calls[0]
      expect(JSON.parse(request.body)).toEqual({
        name: 'Pat Teacher',
        email: 'pat@example.test',
        code: 'ABCD-2345',
        password: 'a-password',
      })
    },
  )

  it.each(cases)(
    'offers the right destinations on Choose your password (%s, %s)',
    async (enabled, app, _grid, href) => {
      render(
        <InitialPasswordForm
          email="pat@example.test"
          classroomEnabled={enabled}
          classroomRequested
        />,
      )
      expect(Boolean(screen.queryByRole('group', { name: 'Confirm and go to:' }))).toBe(enabled)
      type('New password', 'my-own-password')
      type('Confirm password', 'my-own-password')
      fireEvent.click(button(app || 'Save password'))
      await waitFor(() => expect(replace).toHaveBeenCalledWith(href))
    },
  )

  it.each([null, '0'])(
    'Enter on Choose your password honors the visit’s choice (stored %s)',
    async (stored) => {
      if (stored !== null) window.localStorage.setItem(CLASSROOM_TICK_STORAGE_KEY, stored)
      render(<InitialPasswordForm email="pat@example.test" classroomEnabled classroomRequested />)
      type('New password', 'my-own-password')
      type('Confirm password', 'my-own-password')
      submitWithEnter('Confirm password')
      await waitFor(() => expect(replace).toHaveBeenCalledWith(CLASSROOM_MANAGER_HOP))
    },
  )
})
