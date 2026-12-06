// @vitest-environment jsdom
/**
 * Issue #632 at the call sites: a dropped connection or a failed request shows a plain sentence, not
 * the browser's raw TypeError text ("Failed to fetch", "Load failed") or a bare status code. The
 * helper itself is pinned in `wireError.spec.ts`; these prove two screens a teacher uses actually
 * route through it.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

import RequestEditingButton from '@/components/RequestEditingButton'
import ReplyBox from '@/app/(frontend)/messages/ReplyBox'
import {
  NETWORK_ERROR_MESSAGE,
  NO_PERMISSION_MESSAGE,
  SERVER_ERROR_MESSAGE,
  SESSION_ENDED_MESSAGE,
} from '@/lib/wireError'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const failures: [string, () => Promise<Response>, string][] = [
  ['Chrome offline', () => Promise.reject(new TypeError('Failed to fetch')), NETWORK_ERROR_MESSAGE],
  ['Safari offline', () => Promise.reject(new TypeError('Load failed')), NETWORK_ERROR_MESSAGE],
  [
    'Firefox offline',
    () => Promise.reject(new TypeError('NetworkError when attempting to fetch resource.')),
    NETWORK_ERROR_MESSAGE,
  ],
  [
    'a 500 with no reason',
    () => Promise.resolve(Response.json({}, { status: 500 })),
    SERVER_ERROR_MESSAGE,
  ],
  [
    'a JSON 502 whose only message is "502 Bad Gateway"',
    () => Promise.resolve(Response.json({ message: '502 Bad Gateway' }, { status: 502 })),
    SERVER_ERROR_MESSAGE,
  ],
  [
    'a proxy’s 502 page',
    () => Promise.resolve(new Response('<html>Bad gateway</html>', { status: 502 })),
    SERVER_ERROR_MESSAGE,
  ],
]

describe('Request editing access', () => {
  it.each(failures)('%s → a plain sentence', async (_name, fetchResult, expected) => {
    vi.stubGlobal('fetch', vi.fn(fetchResult))
    render(<RequestEditingButton planId={4} />)
    fireEvent.click(screen.getByRole('button', { name: 'Request editing access' }))
    expect((await screen.findByRole('alert')).textContent).toBe(expected)
  })

  const reply = (body: unknown, status: number) =>
    vi.fn(() => Promise.resolve(Response.json(body, { status })))
  const click = () => {
    render(<RequestEditingButton planId={4} />)
    fireEvent.click(screen.getByRole('button', { name: 'Request editing access' }))
  }

  it('confirms a sent request', async () => {
    vi.stubGlobal('fetch', reply({ ok: true }, 200))
    click()
    expect(
      await screen.findByText('Request sent — an administrator will be in touch.'),
    ).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    [401, { errors: [{ message: 'Unauthorized' }] }],
    [401, { errors: [{ message: 'You must be signed in to request editing access.' }] }],
    [401, {}],
  ])('a %i %j → your session has ended', async (status, body) => {
    vi.stubGlobal('fetch', reply(body, status))
    click()
    expect((await screen.findByRole('alert')).textContent).toBe(SESSION_ENDED_MESSAGE)
  })

  it.each([
    [
      { errors: [{ message: 'Only teachers can request editing access.' }] },
      'Only teachers can request editing access.',
    ],
    [{ errors: [{ message: 'Forbidden' }] }, NO_PERMISSION_MESSAGE],
    // A 4xx's top-level text is a proxy's or policy layer's, not Payload's reason.
    [{ message: 'Access denied by upstream policy.' }, NO_PERMISSION_MESSAGE],
    [{}, NO_PERMISSION_MESSAGE],
  ])('a 403 %j → "%s"', async (body, expected) => {
    vi.stubGlobal('fetch', reply(body, 403))
    click()
    expect((await screen.findByRole('alert')).textContent).toBe(expected)
  })

  it.each([
    ['502 Proxy Error', SERVER_ERROR_MESSAGE],
    ['HTTP/1.1 503 Backend fetch failed', SERVER_ERROR_MESSAGE],
    ['Upstream error (504)', SERVER_ERROR_MESSAGE],
  ])('a 5xx whose reason is the label "%s" → the server sentence', async (label, expected) => {
    vi.stubGlobal('fetch', reply({ errors: [{ message: label }] }, 502))
    click()
    expect((await screen.findByRole('alert')).textContent).toBe(expected)
  })

  it('an HTML 429 from a proxy is an unreadable body → the server sentence', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('<html>Too Many Requests</html>', { status: 429 }))),
    )
    click()
    expect((await screen.findByRole('alert')).textContent).toBe(SERVER_ERROR_MESSAGE)
  })

  it('keeps the server’s own reason', async () => {
    const reason = 'No administrator is available to receive the request.'
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(Response.json({ errors: [{ message: reason }] }, { status: 503 })),
      ),
    )
    render(<RequestEditingButton planId={4} />)
    fireEvent.click(screen.getByRole('button', { name: 'Request editing access' }))
    expect((await screen.findByRole('alert')).textContent).toBe(reason)
  })
})

describe('Reply to a message', () => {
  it.each(failures)('%s → a plain sentence', async (_name, fetchResult, expected) => {
    vi.stubGlobal('fetch', vi.fn(fetchResult))
    render(<ReplyBox recipientId={2} recipientName="Ama" messageId={9} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
    fireEvent.change(screen.getByPlaceholderText('Reply to Ama…'), { target: { value: 'Thanks' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    expect((await screen.findByRole('alert')).textContent).toBe(expected)
  })
})
