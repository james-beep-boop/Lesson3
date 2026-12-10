import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  queueAccountConfirmationEmail,
  suppressInlineConfirmationEmail,
} from '../../src/hooks/accountConfirmation'
import { usesEmailedConfirmation } from '../../src/lib/accountConfirmation'

afterEach(() => vi.unstubAllEnvs())

const run = async ({
  operation = 'create',
  overrideAccess,
  pathname = '/api/users/first-register',
  disableVerificationEmail,
  settingsReadFails = false,
}: {
  operation?: string
  overrideAccess?: boolean
  pathname?: string
  disableVerificationEmail?: boolean
  settingsReadFails?: boolean
}) => {
  vi.stubEnv('SMTP_HOST', 'smtp.example.test')
  const args = { data: { email: 'first@lesson3.local' }, disableVerificationEmail }
  const queue = vi.fn()
  const logger = { error: vi.fn() }
  const findGlobal = vi.fn(async () => {
    if (settingsReadFails) throw new Error('Settings unavailable')
    return { features: { emailConfirmation: true } }
  })
  const req = { pathname, context: {}, payload: { findGlobal, logger, jobs: { queue } } }
  const result = suppressInlineConfirmationEmail({ args, operation, overrideAccess, req } as never)
  await queueAccountConfirmationEmail({ doc: { id: 1 }, operation, req } as never)
  return { result, req, queue, logger }
}

describe('account confirmation email hooks', () => {
  it('uses administrator approval when a previously configured SMTP host is removed', () => {
    vi.stubEnv('SMTP_HOST', '')
    expect(usesEmailedConfirmation(true)).toBe(false)
  })

  it('suppresses both inline and queued email for the trusted bootstrap create', async () => {
    const { result, queue } = await run({ overrideAccess: true })
    expect(result).toMatchObject({ disableVerificationEmail: true })
    expect(queue).not.toHaveBeenCalled()
  })

  it.each(['/api/users', '/api/users/first-register'])(
    'queues the email on the account transaction when an ordinary create opts in (%s)',
    async (pathname) => {
      const { result, req, queue } = await run({ overrideAccess: false, pathname })
      expect(result).toMatchObject({ disableVerificationEmail: true })
      expect(queue).toHaveBeenCalledExactlyOnceWith({
        input: { userId: 1 },
        task: 'accountConfirmationEmail',
        req,
      })
    },
  )

  it('honours an explicit Local API opt-out', async () => {
    const { result, queue } = await run({
      overrideAccess: true,
      pathname: '/scripts/seed',
      disableVerificationEmail: true,
    })
    expect(result).toMatchObject({ disableVerificationEmail: true })
    expect(queue).not.toHaveBeenCalled()
  })

  it('leaves the account for administrator approval if settings cannot be read', async () => {
    const { result, queue, logger } = await run({
      pathname: '/api/users',
      settingsReadFails: true,
    })
    expect(result).toMatchObject({ disableVerificationEmail: true })
    expect(queue).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'system_settings_read_failed' }),
      expect.any(String),
    )
  })

  it('leaves an update alone', async () => {
    const { result, queue } = await run({ operation: 'update', overrideAccess: true })
    expect(result).toMatchObject({ disableVerificationEmail: undefined })
    expect(queue).not.toHaveBeenCalled()
  })
})
