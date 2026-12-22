// @vitest-environment jsdom
/** Manage → System → Features: Classroom Manager's school key (issue 1090). */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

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

import { ClassroomKeyPanel } from '../../src/components/Manage/ClassroomKeyPanel'
import { readClassroomKey } from '../../src/components/Manage/readClassroomKey'
import { recordCurrentClassroomKey } from '../../src/lib/currentClassroomKey'

const MADE = { createdAt: '2026-12-14T01:00:00.000Z' }

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

/** Open the prompt, type a password and confirm; answer the request with `reply`. */
function revokeWith(reply: Response) {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => reply)
  vi.stubGlobal('fetch', fetcher)
  fireEvent.click(screen.getByRole('button', { name: 'Revoke key' }))
  const dialog = screen.getByRole('dialog')
  fireEvent.change(dialog.querySelector('input[type="password"]')!, {
    target: { value: 'my-password' },
  })
  fireEvent.submit(dialog.querySelector('form')!)
  return fetcher
}

it('says when the key was made, and revokes it only after a password', async () => {
  render(<ClassroomKeyPanel initial={MADE} />)
  expect(screen.getByText(/There is a key\. It was made on/).textContent).toContain('2026')

  const fetcher = revokeWith(Response.json({ ok: true }))
  await screen.findByText(/The key is revoked and no longer works\./)
  expect(fetcher).toHaveBeenCalledOnce()
  const [url, init] = fetcher.mock.lastCall!
  expect(url).toBe('/api/manage/classroom-key/revoke')
  expect(JSON.parse(String(init.body))).toEqual({ password: 'my-password' })
  expect(screen.queryByRole('button', { name: 'Revoke key' })).toBeNull()
  expect(refresh).toHaveBeenCalledOnce()
})

it('keeps the key on the page, and says why, when the server refuses', async () => {
  render(<ClassroomKeyPanel initial={MADE} />)
  revokeWith(
    Response.json({ errors: [{ message: 'That password is not correct.' }] }, { status: 401 }),
  )
  await screen.findByText('That password is not correct.')
  expect(screen.getByText(/There is a key/)).toBeTruthy()
  await waitFor(() => expect(refresh).not.toHaveBeenCalled())
})

it('shows a new key made after a revoke', async () => {
  const { rerender } = render(<ClassroomKeyPanel initial={MADE} />)
  revokeWith(Response.json({ ok: true }))
  await screen.findByText(/The key is revoked/)
  rerender(<ClassroomKeyPanel initial={{ createdAt: '2026-12-15T01:00:00.000Z' }} />)
  expect(screen.getByText(/There is a key/)).toBeTruthy()
})

it('has nothing to revoke when there is no key, and says so when it cannot tell', () => {
  const { rerender } = render(<ClassroomKeyPanel initial="none" />)
  expect(screen.getByText(/There is no key\./)).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  rerender(<ClassroomKeyPanel initial="unavailable" />)
  expect(screen.getByRole('alert').textContent).toContain('could not be read')
  expect(screen.queryByText(/There is no key/)).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

it('shows only the key that works now, and never lets a failed read break Manage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lesson3-classroom-key-panel-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', dir)
  try {
    const find = vi.fn().mockResolvedValue({ docs: [{ id: 1, ...MADE }] })
    const payload = { find, logger: { error: vi.fn() } } as never
    // A row that came back with an older database is not a key.
    expect(await readClassroomKey(payload)).toBe('none')
    await recordCurrentClassroomKey('hmac-of-the-key')
    expect(await readClassroomKey(payload)).toEqual(MADE)
    find.mockResolvedValueOnce({ docs: [] })
    expect(await readClassroomKey(payload)).toBe('none')
    find.mockRejectedValueOnce(new Error('database down'))
    expect(await readClassroomKey(payload)).toBe('unavailable')
    await recordCurrentClassroomKey(null)
    expect(await readClassroomKey(payload)).toBe('none')
    // A record that is there but cannot be read is not "no key".
    await rm(join(dir, 'classroom-key', 'current'))
    await mkdir(join(dir, 'classroom-key', 'current'))
    expect(await readClassroomKey(payload)).toBe('unavailable')
  } finally {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  }
})
