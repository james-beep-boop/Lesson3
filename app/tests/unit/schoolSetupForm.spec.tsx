// @vitest-environment jsdom
/**
 * Set up this school asks Offline or Online first (issue 897): two large buttons before any field,
 * then the form with a small "… · Change" line, and the choice goes with the rest of the form.
 */
import React from 'react'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { SchoolSetupForm } from '../../src/app/(frontend)/login/SchoolSetupForm'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } })

it('shows only the two choices before anything is asked', () => {
  render(<SchoolSetupForm />)
  const offline = screen.getByRole('button', { name: /^Offline school setup/ })
  const online = screen.getByRole('button', { name: /^Online school setup/ })
  expect(offline.textContent).toBe(
    'Offline school setupNo internet at the school, or only now and then',
  )
  expect(online.textContent).toBe('Online school setupThe school has its own internet connection')
  expect(screen.queryByLabelText('School name')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Set up this school' })).toBeNull()
  expect(document.querySelector('form')).toBeNull()
})

it.each([
  ['Offline', false],
  ['Online', true],
] as const)(
  'sends the %s choice with the school and administrator details',
  async (kind, value) => {
    const fetch = vi.fn(async () => new Response('{}', { status: 403 }))
    vi.stubGlobal('fetch', fetch)
    render(<SchoolSetupForm />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${kind} school setup`) }))
    expect(screen.getByText(`${kind} school setup ·`, { exact: false })).toBeTruthy()
    fill('School name', 'Kisumu School')
    fill('ARES school code', 'ares-s0035')
    fill('Your name', 'Technician')
    fill('Email address', 'tech@example.test')
    fill('Password', 'School setup password!')
    fill('Password again', 'School setup password!')
    fireEvent.click(screen.getByRole('button', { name: 'Set up this school' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const [, request] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(request.body as string)).toMatchObject({
      schoolName: 'Kisumu School',
      aresSchoolCode: 'ares-s0035',
      onlineSchool: value,
    })
  },
)

it('Change goes back to the two choices', () => {
  render(<SchoolSetupForm />)
  fireEvent.click(screen.getByRole('button', { name: /^Offline school setup/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Change' }))
  expect(screen.getByRole('button', { name: /^Online school setup/ })).toBeTruthy()
  expect(screen.queryByLabelText('School name')).toBeNull()
})

it('lays the two buttons side by side when there is room and stacks them on a phone', () => {
  const css = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../src/app/(frontend)/login/schoolSetup.module.css',
    ),
    'utf8',
  )
  // 2 × 220px fits the 520px column on a computer; a 360px phone has room for one.
  expect(css).toMatch(
    /\.kinds\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(220px,\s*1fr\)\)/,
  )
})
