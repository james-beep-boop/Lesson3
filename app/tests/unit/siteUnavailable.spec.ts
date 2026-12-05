import { afterEach, describe, expect, it, vi } from 'vitest'

import { payloadStartupResponse } from '@/app/siteUnavailable'

const { getPayload } = vi.hoisted(() => ({ getPayload: vi.fn() }))
vi.mock('payload', () => ({ getPayload }))
vi.mock('@payload-config', () => ({ default: {} }))

afterEach(() => vi.restoreAllMocks())

describe('Payload startup response', () => {
  it('lets the page render when Payload initializes', async () => {
    getPayload.mockResolvedValueOnce({})
    await expect(payloadStartupResponse()).resolves.toBeUndefined()
  })

  it.each([
    ['a boot refusal', 'refusing to boot with the public URL https://public.example.test'],
    ['a database error', 'Cannot connect to postgres://db-user:fixture-password@postgres/db'],
  ])('keeps details in the log for %s', async (_cause, detail) => {
    const error = new Error(detail)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    getPayload.mockRejectedValueOnce(error)

    const response = await payloadStartupResponse()
    expect(response?.status).toBe(503)
    expect(response?.headers.get('cache-control')).toBe('no-store')
    const html = await response?.text()
    expect(html).toContain("<h1>This site isn't ready yet</h1>")
    expect(html).not.toContain(detail)
    expect(html).not.toContain('fixture-password')
    expect(html).not.toContain('https://public.example.test')
    expect(log).toHaveBeenCalledWith('Payload initialization failed', error)
  })
})
