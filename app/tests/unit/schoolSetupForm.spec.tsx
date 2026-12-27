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
  // The form waits hidden, so nothing is asked yet and no field or button can be reached.
  expect(document.querySelector('form')?.hidden).toBe(true)
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Set up this school' })).toBeNull()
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

it('Change goes back to the two choices and keeps everything already typed', () => {
  render(<SchoolSetupForm />)
  fireEvent.click(screen.getByRole('button', { name: /^Offline school setup/ }))
  const typed = {
    'School name': 'Kisumu School',
    'ARES school code': 'ares-s0035',
    'Your name': 'Technician',
    'Email address': 'tech@example.test',
    Password: 'School setup password!',
    'Password again': 'School setup password!',
  }
  for (const [label, value] of Object.entries(typed)) fill(label, value)
  fireEvent.click(screen.getByRole('button', { name: 'Change' }))
  expect(document.querySelector('form')?.hidden).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: /^Online school setup/ }))
  expect(screen.getByText('Online school setup ·', { exact: false })).toBeTruthy()
  for (const [label, value] of Object.entries(typed))
    expect((screen.getByLabelText(label, { exact: true }) as HTMLInputElement).value).toBe(value)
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

/** Issue 979: the page's own address becomes the school address for teachers, unless loopback. */
it.each([
  ['http://ares.local:3001/login', 'http://ares.local:3001'],
  ['http://10.42.0.1:3001/login', 'http://10.42.0.1:3001'],
  ['https://test.kenyalessons.org/login', 'https://test.kenyalessons.org'],
  ['http://localhost:3000/login', undefined],
  ['http://127.0.0.1:3000/login', undefined],
])('opened at %s, sends the school address %j', async (url, schoolAddress) => {
  const dom = (globalThis as unknown as { jsdom: { reconfigure(o: { url: string }): void } }).jsdom
  dom.reconfigure({ url })
  try {
    const fetch = vi.fn(async () => new Response('{}', { status: 403 }))
    vi.stubGlobal('fetch', fetch)
    render(<SchoolSetupForm />)
    fireEvent.click(screen.getByRole('button', { name: /^Offline school setup/ }))
    fill('School name', 'Kisumu School')
    fill('ARES school code', 'ares-s0035')
    fill('Your name', 'Technician')
    fill('Email address', 'tech@example.test')
    fill('Password', 'School setup password!')
    fill('Password again', 'School setup password!')
    fireEvent.click(screen.getByRole('button', { name: 'Set up this school' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const [, request] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(request.body as string).schoolAddress).toBe(schoolAddress)
  } finally {
    dom.reconfigure({ url: 'http://localhost:3000/' })
  }
})

function fillAll(email: string) {
  render(<SchoolSetupForm />)
  fireEvent.click(screen.getByRole('button', { name: /^Offline school setup/ }))
  fill('School name', 'Kisumu School')
  fill('ARES school code', 'ares-s0035')
  fill('Your name', 'Technician')
  fill('Email address', email)
  fill('Password', 'School setup password!')
  fill('Password again', 'School setup password!')
  fireEvent.click(screen.getByRole('button', { name: 'Set up this school' }))
}

/** Mark's v1.26 test: `name@school` passed the browser and failed on the server without a reason. */
it('says beside the email field that an address without an ending is not enough, and sends nothing', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  fillAll('name@school')
  const hint = await screen.findByText('Write a full email address, such as name@school.org.')
  const field = screen.getByLabelText('Email address', { exact: true })
  expect(field.getAttribute('aria-invalid')).toBe('true')
  expect(field.getAttribute('aria-describedby')).toContain(hint.id)
  expect(fetch).not.toHaveBeenCalled()
})

it("shows the server's own reason for a refused setup", async () => {
  const errors = [{ message: 'Use at most 1024 characters for the password.' }]
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ errors }), { status: 400 })),
  )
  fillAll('tech@school.org')
  expect(await screen.findByText('Use at most 1024 characters for the password.')).toBeTruthy()
})

it.each([
  [500, JSON.stringify({ errors: [{ message: 'relation "users" does not exist' }] })],
  [400, 'not json'],
])('keeps the general sentence for a %i answer it cannot show', async (status, body) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status })),
  )
  fillAll('tech@school.org')
  expect(
    await screen.findByText('Could not set up the school. Check the details and try again.'),
  ).toBeTruthy()
})
