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

// Both Manage panels save through the same password-confirmed request. These cases pin what a
// Site Administrator sees after each outcome, for each panel, and that the typed password is gone
// afterwards. The wording differs between the panels on purpose (see each panel's failure rule).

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
  },
}

type Panel = {
  key: 'features' | 'terms'
  render: () => void
  /** Opens the password prompt for a change. */
  openPrompt: () => void
  submit: string
  reload: string
}

const panels: Panel[] = [
  {
    key: 'features',
    render: () => render(<SystemFeaturesPanel initial={FEATURES} />),
    openPrompt: () => {
      fireEvent.click(screen.getByLabelText('Discussions enabled'))
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    },
    submit: 'Save settings',
    reload: 'Reload settings',
  },
  {
    key: 'terms',
    render: () =>
      render(<TermDatesPanel corrections={[early]} updatedAt={UPDATED} today="2026-12-14" />),
    openPrompt: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Change Term 3, 2027' }))
      const form = screen.getByRole('form', { name: 'Change Term 3, 2027' })
      fireEvent.change(within(form).getByLabelText('Last day'), { target: { value: '2027-10-29' } })
      fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    },
    submit: 'Save term dates',
    reload: 'Reload page',
  },
]

const outcomes: {
  name: string
  reply: () => Response
  features: string
  terms: string
  reload: boolean
}[] = [
  {
    name: 'a wrong password',
    reply: () =>
      Response.json({ errors: [{ message: 'That password is not correct.' }] }, { status: 401 }),
    features: 'That password is not correct.',
    terms: 'That password is not correct.',
    reload: false,
  },
  {
    name: 'a signed-out session',
    reply: () => Response.json({ errors: [{ message: 'Unauthorized' }] }, { status: 401 }),
    features: 'Your session has ended. Please sign in again.',
    terms: 'Your session has ended. Please sign in again.',
    reload: false,
  },
  {
    name: 'a stale copy (409)',
    reply: () =>
      Response.json(
        { errors: [{ message: 'Settings changed since you loaded them — reload before saving.' }] },
        { status: 409 },
      ),
    features: 'Settings changed since you loaded them — reload before saving.',
    terms: 'Settings changed since you opened this page. Reload the page, then try again.',
    reload: true,
  },
  {
    name: 'a rate limit (429) with a plain page',
    reply: () => new Response('<html>Too Many Requests</html>', { status: 429 }),
    features: 'Too many attempts. Wait before trying again.',
    terms: 'Too many attempts. Wait before trying again.',
    reload: false,
  },
  {
    name: 'a server fault (500) with no reason',
    reply: () => new Response(null, { status: 500 }),
    features: 'Something went wrong on our side. Reload the settings before saving again.',
    terms: 'Something went wrong on our side. Please try again.',
    reload: true,
  },
  {
    name: 'a lost connection',
    reply: () => {
      throw new TypeError('network')
    },
    features:
      'We could not confirm the Save. Reload to see the current settings before trying again.',
    terms: 'We could not confirm the save. Reload the page to see the dates in use.',
    reload: true,
  },
]

describe.each(panels)('save from $key', (panel) => {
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
      const expected = panel.key === 'features' ? outcome.features : outcome.terms
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(expected))
      expect((screen.getByLabelText('Your password') as HTMLInputElement).value).toBe('')
      expect(document.body.innerHTML).not.toContain('typed-secret')
      expect(screen.queryByRole('button', { name: panel.reload }) !== null).toBe(outcome.reload)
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
