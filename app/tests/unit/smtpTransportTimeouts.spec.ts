import { describe, expect, it } from 'vitest'

import { buildSmtpTransportOptions } from '@/lib/smtpTransport'

// The limits that keep one hung send from holding up the shared job runner (issue 736). nodemailer's
// defaults are 2 minutes to connect, 30 seconds for the greeting and 10 minutes of silence.
const LIMIT_KEYS = ['connectionTimeout', 'greetingTimeout', 'socketTimeout', 'dnsTimeout'] as const

describe('SMTP transport time limits', () => {
  it.each([465, 587])('sets every time limit to 20 seconds or less on port %i', (port) => {
    const options = buildSmtpTransportOptions({
      host: 'smtp.example.org',
      port,
      user: 'mailer',
      pass: 'secret',
    })
    for (const key of LIMIT_KEYS) {
      const value = options[key]
      expect(value, key).toEqual(expect.any(Number))
      expect(value, key).toBeGreaterThan(0)
      expect(value, key).toBeLessThanOrEqual(20_000)
    }
  })

  it('keeps the connection, host and credentials the same as before', () => {
    const options = buildSmtpTransportOptions({
      host: 'smtp.example.org',
      port: 465,
      user: 'mailer',
      pass: 'secret',
    })
    expect(options).toMatchObject({
      host: 'smtp.example.org',
      port: 465,
      secure: true,
      auth: { user: 'mailer', pass: 'secret' },
    })
    expect(
      buildSmtpTransportOptions({ host: 'h', port: 587, user: undefined, pass: undefined }),
    ).toMatchObject({ secure: false })
  })
})
