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

import DocButtons from '@/components/DocButtons'
import RequestEditingButton from '@/components/RequestEditingButton'
import ReplyBox from '@/app/(frontend)/messages/ReplyBox'
import { NETWORK_ERROR_MESSAGE, SERVER_ERROR_MESSAGE, SESSION_ENDED_MESSAGE } from '@/lib/wireError'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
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

// The export driver is left as it is by #632; DocButtons turns its status-coded wording into the
// plain sentence where it is shown.
describe('PDF and Word buttons', () => {
  it.each([
    [
      'a proxy’s 502 page',
      () => Promise.resolve(new Response('<html>Bad gateway</html>', { status: 502 })),
      SERVER_ERROR_MESSAGE,
    ],
    [
      'a 500 with no reason',
      () => Promise.resolve(Response.json({}, { status: 500 })),
      SERVER_ERROR_MESSAGE,
    ],
    ['a 401', () => Promise.resolve(Response.json({}, { status: 401 })), SESSION_ENDED_MESSAGE],
    ['offline', () => Promise.reject(new TypeError('Failed to fetch')), NETWORK_ERROR_MESSAGE],
  ])('%s → a plain sentence, with no status code', async (_name, fetchResult, expected) => {
    vi.stubGlobal('fetch', vi.fn(fetchResult))
    vi.spyOn(window, 'open').mockReturnValue(null)
    for (const name of [/PDF/, /Word/]) {
      cleanup()
      render(<DocButtons versionId={3} tag={'lesson-plan' as never} />)
      fireEvent.click(screen.getByRole('button', { name }))
      const text = (await screen.findByRole('alert')).textContent
      expect(text).toBe(expected)
      expect(text).not.toMatch(/\(\d{3}\)/)
    }
  })
})
