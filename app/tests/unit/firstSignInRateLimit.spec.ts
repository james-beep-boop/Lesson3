import type { PayloadRequest } from 'payload'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.resetModules()
})

it('uses both configured first sign-in rate-limit values', async () => {
  vi.stubEnv('RATE_LIMIT_FIRST_SIGN_IN_CLIENT_MAX', '2')
  vi.stubEnv('RATE_LIMIT_FIRST_SIGN_IN_CLIENT_WINDOW_MS', '3000')
  vi.spyOn(Date, 'now').mockReturnValue(1000)
  const { consumeRateLimit } = await import('@/lib/rateLimit')
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ count: 2 }] })
    .mockResolvedValueOnce({ rows: [{ count: 3 }] })
  const req = { payload: { db: { drizzle: { execute } } } } as unknown as PayloadRequest
  await expect(consumeRateLimit(req, 'firstSignInClient', 'client')).resolves.toEqual({
    ok: true,
    retryAfterSec: 0,
  })
  await expect(consumeRateLimit(req, 'firstSignInClient', 'client')).resolves.toEqual({
    ok: false,
    retryAfterSec: 2,
  })
})
