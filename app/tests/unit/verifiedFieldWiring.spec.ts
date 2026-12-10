/**
 * Email-verification WIRING guard (2026-07-09 open-registration hardening).
 *
 * Two invariants a future edit could silently break:
 *  1. `auth.verify` stays ON and delivery uses the account confirmation job.
 *  2. The `_verified` base-field OVERRIDE keeps its Site-Admin-only create/update axes. Payload's
 *     default gives EVERY authenticated user all three axes (defaultAccess in installed
 *     auth/baseFields/verification.js) — and open registration makes the create axis
 *     load-bearing: without the override, a signup body carrying `_verified: true` self-verifies.
 *     tests/http proves the strip end-to-end; this pins the wiring DB-free so a mis-wire is
 *     caught the instant it lands.
 */
import { afterEach, describe, it, expect, vi } from 'vitest'

import { Users } from '../../src/collections/Users'
import { emailReadAccess, siteAdminField } from '../../src/access'
import { verifyEmailThrottledEndpoint } from '../../src/endpoints/verifyEmail'
import {
  queueAccountConfirmationEmail,
  suppressInlineConfirmationEmail,
} from '../../src/hooks/accountConfirmation'
import { accountConfirmationEmailTask } from '../../src/jobs/accountConfirmationEmail'

afterEach(() => vi.unstubAllEnvs())

const fieldNamed = (name: string) =>
  Users.fields.find((f) => 'name' in f && f.name === name) as
    { access?: Record<string, unknown>; index?: boolean } | undefined

const verifiedField = fieldNamed('_verified')

describe('email-verification wiring (auth.verify + the _verified override)', () => {
  it('requires confirmation and intercepts inline delivery before handing off to the job', () => {
    expect((Users.auth as { verify?: unknown }).verify).toBe(true)
    expect(Users.hooks?.beforeOperation).toContain(suppressInlineConfirmationEmail)
    expect(Users.hooks?.afterChange).toContain(queueAccountConfirmationEmail)
  })

  it('the confirmation job emails the frontend link with the stored token', async () => {
    vi.stubEnv('SMTP_HOST', 'smtp.example.test')
    vi.stubEnv('ADMIN_URL', 'https://school.example.test')
    const sendEmail = vi.fn()
    await runConfirmationJob(
      { email: 'teacher@example.test', _verified: false, _verificationToken: 'fixture-token' },
      sendEmail,
    )
    expect(sendEmail).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        to: 'teacher@example.test',
        html: expect.stringContaining(
          'https://school.example.test/verify-email?token=fixture-token',
        ),
      }),
    )
  })

  it('skips removed and already confirmed accounts', async () => {
    const sendEmail = vi.fn()
    await runConfirmationJob(null, sendEmail)
    await runConfirmationJob({ _verified: true, _verificationToken: 'old-token' }, sendEmail)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('_verified create/update are Site-Admin-only; read is self-or-admin', () => {
    expect(verifiedField).toBeTruthy()
    expect(verifiedField?.access?.create).toBe(siteAdminField)
    expect(verifiedField?.access?.update).toBe(siteAdminField)
    expect(verifiedField?.access?.read).toBe(emailReadAccess)
  })

  it('email update is Site-Admin-only — a self-service change would bypass verification (Codex 2026-07-10)', () => {
    expect(fieldNamed('email')?.access?.update).toBe(siteAdminField)
  })

  it('_verificationToken is indexed — the public verify endpoint looks it up per request', () => {
    expect(fieldNamed('_verificationToken')?.index).toBe(true)
  })

  it('the throttled verify endpoint is registered with the exact native path+method it must shadow', () => {
    expect(Users.endpoints).toContain(verifyEmailThrottledEndpoint)
    // Must match installed payload's auth endpoint ('/verify/:id', post) or the shadow silently
    // stops applying; the http 429 test is the wire-level proof it does.
    expect(verifyEmailThrottledEndpoint.path).toBe('/verify/:id')
    expect(verifyEmailThrottledEndpoint.method).toBe('post')
  })
})

async function runConfirmationJob(user: unknown, sendEmail: ReturnType<typeof vi.fn>) {
  const handler = accountConfirmationEmailTask.handler
  if (typeof handler !== 'function') throw new Error('Expected an inline task handler')
  return handler({
    input: { userId: 1 },
    req: { payload: { findByID: vi.fn().mockResolvedValue(user), sendEmail } },
  } as never)
}
