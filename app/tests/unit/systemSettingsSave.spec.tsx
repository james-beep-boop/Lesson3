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

import { SystemFeaturesPanel } from '../../src/components/Manage/SystemFeaturesPanel'
import { TermDatesPanel } from '../../src/components/Manage/TermDatesPanel'

// Both Manage panels save through one password-confirmed request and share one failure rule. These
// cases pin what a Site Administrator sees after each outcome, on each panel, and that the typed
// password is gone afterwards.

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const UPDATED = '2026-12-14T01:00:00.000Z'
const early = { year: 2027, term: 1, start: '2027-01-04', end: '2027-03-26' }
const FEATURES = {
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
  updatedAt: UPDATED,
}
const SAVED = {
  updatedAt: '2026-12-14T02:00:00.000Z',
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
}

const panels = [
  {
    name: 'Features',
    render: () => render(<SystemFeaturesPanel initial={FEATURES} />),
    openPrompt: () => {
      fireEvent.click(screen.getByLabelText('Discussions enabled'))
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    },
    submit: 'Save settings',
  },
  {
    name: 'Term dates',
    render: () =>
      render(<TermDatesPanel corrections={[early]} updatedAt={UPDATED} today="2026-12-14" />),
    openPrompt: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Change Term 3, 2027' }))
      const form = screen.getByRole('form', { name: 'Change Term 3, 2027' })
      fireEvent.change(within(form).getByLabelText('Last day'), { target: { value: '2027-10-29' } })
      fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    },
    submit: 'Save term dates',
  },
]

const json = (body: unknown, status: number) => Response.json(body, { status })

// Each outcome names its message once: both panels must show exactly this.
const outcomes: {
  name: string
  reply: () => Response
  message: string
  reload: boolean
}[] = [
  {
    name: 'a wrong password',
    reply: () => json({ errors: [{ message: 'That password is not correct.' }] }, 401),
    message: 'That password is not correct.',
    reload: false,
  },
  {
    name: 'a signed-out session',
    reply: () => json({ errors: [{ message: 'Unauthorized' }] }, 401),
    message: 'Your session has ended. Please sign in again.',
    reload: false,
  },
  {
    name: 'a stale copy (409) with the server’s reason',
    reply: () =>
      json(
        { errors: [{ message: 'Settings changed since you loaded them — reload before saving.' }] },
        409,
      ),
    message: 'Settings changed since you loaded them — reload before saving.',
    reload: true,
  },
  {
    name: 'a stale copy (409) with an empty body',
    reply: () => new Response(null, { status: 409 }),
    message: 'Settings changed since you loaded them. Reload before saving.',
    reload: true,
  },
  {
    name: 'a stale copy (409) with an HTML page',
    reply: () => new Response('<html>Conflict</html>', { status: 409 }),
    message: 'Settings changed since you loaded them. Reload before saving.',
    reload: true,
  },
  {
    name: 'a rate limit (429) with a plain page',
    reply: () => new Response('<html>Too Many Requests</html>', { status: 429 }),
    message: 'Too many attempts. Wait before trying again.',
    reload: false,
  },
  {
    name: 'a server fault (500) with no reason',
    reply: () => new Response(null, { status: 500 }),
    message: 'Something went wrong on our side. Reload the settings before saving again.',
    reload: true,
  },
  {
    name: 'a server fault (503) with a reason',
    reply: () => json({ errors: [{ message: 'The database is busy.' }] }, 503),
    message: 'The database is busy. Reload the settings before saving again.',
    reload: true,
  },
  {
    name: 'a server fault (502) whose reason asks to try again',
    reply: () => json({ errors: [{ message: 'Downloads are busy. Try again in a moment.' }] }, 502),
    message: 'Downloads are busy. Reload the settings before saving again.',
    reload: true,
  },
  {
    name: 'a lost connection',
    reply: () => {
      throw new TypeError('network')
    },
    message:
      'We could not confirm the Save. Reload to see the current settings before trying again.',
    reload: true,
  },
]

describe.each(panels)('save from $name', (panel) => {
  it.each(outcomes)(
    'after $name, shows the message, asks for a reload only when needed, and clears the password',
    async (outcome) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => outcome.reply()),
      )
      panel.render()
      panel.openPrompt()
      fireEvent.change(screen.getByLabelText('Your password'), {
        target: { value: 'typed-secret' },
      })
      fireEvent.click(screen.getByRole('button', { name: panel.submit }))
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(outcome.message))
      expect((screen.getByLabelText('Your password') as HTMLInputElement).value).toBe('')
      expect(document.body.innerHTML).not.toContain('typed-secret')
      expect(screen.queryByRole('button', { name: 'Reload settings' }) !== null).toBe(
        outcome.reload,
      )
      expect(refresh).not.toHaveBeenCalled()
    },
  )

  it('after a save, closes the prompt, refreshes, and leaves no password behind', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(SAVED)),
    )
    panel.render()
    panel.openPrompt()
    fireEvent.change(screen.getByLabelText('Your password'), {
      target: { value: 'typed-secret' },
    })
    fireEvent.click(screen.getByRole('button', { name: panel.submit }))
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.body.innerHTML).not.toContain('typed-secret')
  })
})
