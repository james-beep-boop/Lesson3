import { forgotPasswordOperation, type PayloadRequest } from 'payload'
import { afterEach, expect, it, vi } from 'vitest'

import { forgotPasswordQueuedEndpoint } from '@/endpoints/forgotPassword'
import { enqueueDetached } from '@/lib/enqueue'
import { jsonBody } from '../helpers/fakeReq'

vi.mock('payload', async (original) => ({
  ...(await original<typeof import('payload')>()),
  forgotPasswordOperation: vi.fn(),
}))
vi.mock('@/lib/enqueue', () => ({ enqueueDetached: vi.fn() }))

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
})

it('returns the same reply for pending, unknown and ordinary accounts and only emails the ordinary account', async () => {
  vi.stubEnv('SMTP_HOST', 'smtp.example.test')
  const authOperation = vi.mocked(forgotPasswordOperation)
  authOperation
    .mockResolvedValueOnce('pending-test-token')
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('regular-test-token')
  const find = vi
    .fn()
    .mockResolvedValueOnce({ docs: [{ id: 7, firstSignInPending: true }] })
    .mockResolvedValueOnce({ docs: [{ id: 8, firstSignInPending: false }] })
  const payload = { collections: { users: {} }, find }
  const responses = []
  for (const email of ['pending@example.test', 'unknown@example.test', 'regular@example.test']) {
    const req = {
      ...jsonBody({ email }),
      payload,
    } as unknown as PayloadRequest
    const response = await forgotPasswordQueuedEndpoint.handler(req)
    expect(response.status).toBe(200)
    responses.push(await response.text())
  }
  expect(new Set(responses).size).toBe(1)
  expect(enqueueDetached).toHaveBeenCalledExactlyOnceWith(payload, {
    task: 'passwordResetEmail',
    input: { userId: 8 },
  })
})
