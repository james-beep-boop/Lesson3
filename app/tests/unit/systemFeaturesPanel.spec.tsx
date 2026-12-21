// @vitest-environment jsdom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ADVANCED_ACTIONS, type AdvancedAction } from '../../src/lib/advancedTools'

const refresh = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
vi.mock('@payloadcms/ui', () => ({
  useConfig: () => ({ config: { routes: { api: '/api' } } }),
  Button: ({
    children,
    onClick,
    disabled,
  }: {
    children: React.ReactNode
    onClick: () => void
    disabled: boolean
  }) => (
    <button onClick={onClick} disabled={disabled}>
      {children}
    </button>
  ),
}))

import { SystemFeaturesPanel } from '../../src/components/Manage/SystemFeaturesPanel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const INITIAL = {
  schoolName: '',
  schoolAddress: '',
  aresSchoolCode: '',
  features: {
    forumEnabled: true,
    advancedTools: false,
    emailConfirmation: false,
    onlineSchool: true,
    classroomManager: true,
  },
  updatedAt: '2026-10-11T01:00:00.000Z',
}

function openSave(label = 'Discussions enabled') {
  render(<SystemFeaturesPanel initial={INITIAL} />)
  fireEvent.click(screen.getByLabelText(label))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
}

it('lists every advanced action under the switch, with its menu and email requirement', () => {
  const expected: Record<AdvancedAction, string> = {
    combineVersions: 'Combine versions (in the editor’s More menu)',
    showDetails: 'Show details (in the editor’s More menu)',
    emailDocuments: 'Email (in the Share and Presentation menus, when email is set up)',
  }
  render(<SystemFeaturesPanel initial={INITIAL} />)
  const list = screen.getByRole('list', { name: 'Tools shown in Advanced mode' })
  expect(
    within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(ADVANCED_ACTIONS.map((action) => expected[action]))
})

describe('System Features Save', () => {
  it('shows administrator approval and disables the emailed link choice without SMTP', () => {
    render(<SystemFeaturesPanel initial={INITIAL} />)
    const mode = screen.getByLabelText('New accounts are confirmed by') as HTMLSelectElement
    expect(mode.value).toBe('admin')
    expect(
      (within(mode).getByRole('option', { name: 'Emailed link' }) as HTMLOptionElement).disabled,
    ).toBe(true)
    expect(screen.getByText(/Email is not set up on this site/)).toBeTruthy()
  })

  it('never writes when toggled or when confirmation is cancelled', () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    openSave()
    expect(screen.getByText('Switch Discussions off.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(fetch).not.toHaveBeenCalled()
    expect((screen.getByLabelText('Discussions enabled') as HTMLInputElement).checked).toBe(false)
  })

  it('sends only the pending change, password and original freshness token', async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        updatedAt: '2026-10-11T02:00:00.000Z',
        schoolName: '',
        schoolAddress: '',
        aresSchoolCode: '',
        features: {
          forumEnabled: false,
          advancedTools: false,
          emailConfirmation: false,
          onlineSchool: true,
          classroomManager: true,
        },
      }),
    )
    vi.stubGlobal('fetch', fetch)
    openSave()
    fireEvent.change(screen.getByLabelText('Your password'), {
      target: { value: 'secret-for-test' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    const [url, request] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/globals/system-settings/save')
    expect(JSON.parse(request.body as string)).toEqual({
      changes: { forumEnabled: false },
      password: 'secret-for-test',
      expectedUpdatedAt: '2026-10-11T01:00:00.000Z',
    })
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('switching Advanced tools sends only that change and leaves Discussions as it was', async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        updatedAt: '2026-10-11T02:00:00.000Z',
        schoolName: '',
        schoolAddress: '',
        aresSchoolCode: '',
        features: {
          forumEnabled: true,
          advancedTools: true,
          emailConfirmation: false,
          onlineSchool: true,
          classroomManager: true,
        },
      }),
    )
    vi.stubGlobal('fetch', fetch)
    openSave('Advanced tools')
    expect(screen.getByText('Switch Advanced tools on.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(screen.getByText('Advanced tools switched on.')).toBeTruthy())
    const [, request] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(request.body as string).changes).toEqual({ advancedTools: true })
    expect((screen.getByLabelText('Discussions enabled') as HTMLInputElement).checked).toBe(true)
  })

  it('turns "Classroom Manager is installed on this server" off, on by default (issue 1088)', async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        updatedAt: '2026-10-11T02:00:00.000Z',
        schoolName: '',
        schoolAddress: '',
        aresSchoolCode: '',
        features: { ...INITIAL.features, classroomManager: false },
      }),
    )
    vi.stubGlobal('fetch', fetch)
    render(<SystemFeaturesPanel initial={INITIAL} />)
    const box = screen.getByLabelText(
      'Classroom Manager is installed on this server',
    ) as HTMLInputElement
    expect(box.type).toBe('checkbox')
    expect(box.checked).toBe(true)
    expect(
      screen.getByText(
        'Shows “Go to Classroom Manager” on the sign-in page and in the account menu. Turn it off on a server without Classroom Manager.',
      ),
    ).toBeTruthy()
    fireEvent.click(box)
    expect(screen.getByText('Unsaved change: switch Classroom Manager off.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(screen.getByText('Classroom Manager switched off.')).toBeTruthy())
    const [, request] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(request.body as string).changes).toEqual({ classroomManager: false })
  })

  it('changes Offline or Online school with one line saying what it changes (issue 897)', async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        updatedAt: '2026-10-11T02:00:00.000Z',
        schoolName: '',
        schoolAddress: '',
        aresSchoolCode: '',
        features: {
          forumEnabled: true,
          advancedTools: false,
          emailConfirmation: false,
          onlineSchool: false,
          classroomManager: true,
        },
      }),
    )
    vi.stubGlobal('fetch', fetch)
    render(<SystemFeaturesPanel initial={INITIAL} />)
    const kind = screen.getByLabelText('This school is') as HTMLSelectElement
    expect(kind.value).toBe('online')
    expect(kind.getAttribute('aria-describedby')).toBeTruthy()
    expect(document.getElementById(kind.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Online shows the internet features, such as checking online for teaching materials and updates. Offline hides them and marks links to outside websites “needs internet”.',
    )
    fireEvent.change(kind, { target: { value: 'offline' } })
    expect(screen.getByText('Unsaved change: make this school an Offline school.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByText('Make this school an Offline school.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() =>
      expect(screen.getByText('This school is now an Offline school.')).toBeTruthy(),
    )
    const [, request] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(request.body as string).changes).toEqual({ onlineSchool: false })
    // Drawn as a choice of two, never as a checkbox.
    expect(screen.queryByRole('checkbox', { name: /online/i })).toBeNull()
  })

  // A wrong password is the one 401 that keeps the server's words; a signed-out 401 says so plainly.
  it.each([
    [401, 'That password is not correct.', 'That password is not correct.'],
    [401, 'Unauthorized', 'Your session has ended. Please sign in again.'],
    [429, 'Plain refusal.', 'Plain refusal.'],
    // A rate-limiting proxy's page: still told to wait, not that the server failed.
    [429, null, 'Too many attempts. Wait before trying again.'],
  ])(
    'shows the %s refusal "%s", clears the password and keeps the pending change',
    async (status, message, expected) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          message === null
            ? new Response('<html>Too Many Requests</html>', { status })
            : Response.json({ errors: [{ message }] }, { status }),
        ),
      )
      openSave()
      fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'wrong' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(expected))
      expect((screen.getByLabelText('Your password') as HTMLInputElement).value).toBe('')
      expect(refresh).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.getByText('Unsaved change: switch Discussions off.')).toBeTruthy()
    },
  )

  // Save stays disabled until a reload after a 409 or a server fault, so the alert must say to reload
  // whatever the body held.
  it.each([
    [
      '409 with an empty body',
      () => new Response(null, { status: 409 }),
      'Settings changed since you loaded them. Reload before saving.',
    ],
    [
      '409 with an HTML page',
      () => new Response('<html>Conflict</html>', { status: 409 }),
      'Settings changed since you loaded them. Reload before saving.',
    ],
    [
      '409 with the server’s message',
      () =>
        Response.json(
          {
            errors: [{ message: 'Settings changed since you loaded them — reload before saving.' }],
          },
          { status: 409 },
        ),
      'Settings changed since you loaded them — reload before saving.',
    ],
    [
      '500 with no body',
      () => new Response(null, { status: 500 }),
      'Something went wrong on our side. Reload the settings before saving again.',
    ],
    [
      '503 with a specific reason',
      () => Response.json({ errors: [{ message: 'The database is busy.' }] }, { status: 503 }),
      'The database is busy. Reload the settings before saving again.',
    ],
    [
      '503 whose reason asks to try again',
      () =>
        Response.json(
          { errors: [{ message: 'Sign-in is busy — please try again shortly.' }] },
          { status: 503 },
        ),
      'Sign-in is busy. Reload the settings before saving again.',
    ],
    [
      '502 whose reason is followed by "Try again in a moment."',
      () =>
        Response.json(
          { errors: [{ message: 'Downloads are busy. Try again in a moment.' }] },
          { status: 502 },
        ),
      'Downloads are busy. Reload the settings before saving again.',
    ],
  ])('after a %s the alert says to reload', async (_case, reply, expected) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => reply()),
    )
    openSave()
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Reload settings' })).toBeTruthy(),
    )
    expect(screen.getByRole('alert').textContent).toBe(expected)
  })

  it.each(['stale', 'lost response'])(
    'requires a reload after %s instead of blindly resubmitting',
    async (scenario) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          if (scenario === 'lost response') throw new TypeError('network')
          return Response.json({ errors: [{ message: 'Reload before saving.' }] }, { status: 409 })
        }),
      )
      openSave()
      fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Reload settings' })).toBeTruthy(),
      )
      expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(
        true,
      )
    },
  )
})

describe('School address for teachers (issue 979)', () => {
  it('refuses an address that is not an origin before asking for a password', () => {
    render(<SystemFeaturesPanel initial={INITIAL} />)
    const field = screen.getByLabelText('School address for teachers')
    expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toContain(
      'Printed on sign-in sheets and reset links. Teachers open it on the school Wi-Fi.',
    )
    fireEvent.change(field, { target: { value: 'http://ares.local:3001/first-sign-in' } })
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Enter the address teachers type to open Maandalio, for example http://ares.local:3001',
    )
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('saves the normalised address and shows the saved value', async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        updatedAt: '2026-10-11T02:00:00.000Z',
        schoolName: '',
        schoolAddress: 'http://ares.local:3001',
        aresSchoolCode: '',
        features: INITIAL.features,
      }),
    )
    vi.stubGlobal('fetch', fetch)
    render(<SystemFeaturesPanel initial={INITIAL} />)
    fireEvent.change(screen.getByLabelText('School address for teachers'), {
      target: { value: ' HTTP://ARES.local:3001/ ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(
      screen.getByText('Set school address for teachers to “http://ares.local:3001”.'),
    ).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(screen.getByText('School address for teachers saved.')).toBeTruthy())
    const [, request] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(request.body as string).changes).toEqual({
      schoolAddress: 'http://ares.local:3001',
    })
    expect((screen.getByLabelText('School address for teachers') as HTMLInputElement).value).toBe(
      'http://ares.local:3001',
    )
  })
})
