import { afterEach, describe, expect, it, vi } from 'vitest'

import { payloadStartupResponse } from '@/app/siteUnavailable'
import { publicLibraryBootRefusal } from '@/lib/publicLibrary'
import { firstUserBootRefusal } from '@/lib/publicPosture'

const { getPayload } = vi.hoisted(() => ({ getPayload: vi.fn() }))
vi.mock('payload', () => ({ getPayload }))
vi.mock('@payload-config', () => ({ default: {} }))

afterEach(() => vi.restoreAllMocks())

const publicUrl = 'https://public.example.test'
const databaseUrl = 'postgres://db-user:fixture-password@postgres/db'
const token = 'fixture-startup-token'
const firstUserRefusal = firstUserBootRefusal({
  serverUrl: publicUrl,
  userCount: 0,
  allowBootstrap: false,
})

describe('Payload startup response', () => {
  it('lets the page render when Payload initializes', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    getPayload.mockResolvedValueOnce({})
    await expect(payloadStartupResponse()).resolves.toBeUndefined()
    expect(log).not.toHaveBeenCalled()
  })

  it.each([
    [
      'a database error with nested causes',
      new Error(`Cannot connect to ${databaseUrl}`, {
        cause: new Error('The database driver failed', { cause: new Error(token) }),
      }),
    ],
    ['a lookalike boot refusal', new Error(`${firstUserRefusal} Connection: ${databaseUrl}`)],
    ['a rejected string', `Startup rejected the token ${token}`],
  ])('keeps the 503 and log generic for %s', async (_label, error) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    getPayload.mockRejectedValueOnce(error)

    const response = await payloadStartupResponse()
    expect(response?.status).toBe(503)
    expect(response?.headers.get('cache-control')).toBe('no-store')
    const html = await response?.text()
    expect(html).toContain("<h1>This site isn't ready yet</h1>")
    expect(html).not.toMatch(
      /Cannot connect|fixture-password|fixture-startup-token|refusing to boot/,
    )
    expect(log.mock.calls).toEqual([['Payload initialization failed']])
  })

  it.each([
    ['first-user setup', firstUserRefusal, 'ALLOW_FIRST_USER_BOOTSTRAP=1'],
    [
      'public discovery',
      publicLibraryBootRefusal({ enabled: true, serverUrl: undefined }),
      'Set SERVER_URL',
    ],
    [
      'missing secret',
      'PAYLOAD_SECRET is required in production (refusing to boot with an empty secret).',
      'PAYLOAD_SECRET is required in production',
    ],
  ])('logs the fixed guidance for the %s refusal', async (_label, message, guidance) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    getPayload.mockRejectedValueOnce(new Error(message ?? undefined, { cause: new Error(token) }))

    const response = await payloadStartupResponse()
    expect(response?.status).toBe(503)
    const html = await response?.text()
    expect(html).toContain("<h1>This site isn't ready yet</h1>")
    expect(html).not.toContain(guidance)
    expect(html).not.toContain(token)
    expect(log.mock.calls).toEqual([[message]])
    expect(message).toContain('refusing to boot')
    expect(message).toContain(guidance)
  })
})

it('shows the icon in the header of the startup page, and its policy lets the icon load (issue 1305)', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  getPayload.mockRejectedValueOnce(new Error('database down'))
  const response = (await payloadStartupResponse())!
  expect(response.headers.get('content-security-policy')).toContain("; img-src 'self';")
  // The proxy lets this address through while the site cannot start (`copiedServerProxy.spec.ts`).
  expect(await response.text()).toMatch(
    /<header class="brand">\s*<img class="icon" src="\/logos\/boresha-icon\.svg" alt="" width="44" height="44">/,
  )
})

describe('the startup page and search engines (issue 873)', () => {
  const original = process.env.SEARCH_ENGINE_INDEXING
  afterEach(() => {
    if (original === undefined) delete process.env.SEARCH_ENGINE_INDEXING
    else process.env.SEARCH_ENGINE_INDEXING = original
  })

  const startupPage = async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    getPayload.mockRejectedValueOnce(new Error('database down'))
    return (await payloadStartupResponse())!.text()
  }

  it.each([undefined, '', '0', 'false', 'yes'])(
    'carries the robots meta tag when the setting is %j',
    async (value) => {
      if (value === undefined) delete process.env.SEARCH_ENGINE_INDEXING
      else process.env.SEARCH_ENGINE_INDEXING = value
      expect(await startupPage()).toContain('<meta name="robots" content="noindex, nofollow">')
    },
  )

  it('has no robots meta tag when the setting is 1', async () => {
    process.env.SEARCH_ENGINE_INDEXING = '1'
    expect(await startupPage()).not.toContain('name="robots"')
  })
})
