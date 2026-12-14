import { PRODUCT_NAME } from '../lib/productName'
import type { TaskConfig } from 'payload'

import { canEmailAccountConfirmation } from '../lib/accountConfirmation'
import { emailLinkBase } from '../lib/emailLinkBase'
import { captureException } from '../lib/errorTracking'

export const ACCOUNT_CONFIRMATION_EMAIL_SLUG = 'accountConfirmationEmail' as const

export const accountConfirmationEmailTask: TaskConfig<{
  input: { userId: number }
  output: object
}> = {
  slug: ACCOUNT_CONFIRMATION_EMAIL_SLUG,
  retries: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 } },
  inputSchema: [{ name: 'userId', type: 'number', required: true }],
  handler: async ({ input, req }) => {
    const { userId } = input
    // Keep the confirmation token on the account. Failed jobs may be retained for diagnosis.
    const user = await req.payload.findByID({
      collection: 'users',
      id: userId,
      depth: 0,
      overrideAccess: true,
      showHiddenFields: true,
      disableErrors: true,
    })
    if (!user || user._verified || !user._verificationToken) return { output: {} }

    const url = `${emailLinkBase()}/verify-email?token=${user._verificationToken}`
    try {
      if (!canEmailAccountConfirmation()) throw new Error('Email is not set up on this site.')
      await req.payload.sendEmail({
        to: user.email,
        subject: `Verify your email — ${PRODUCT_NAME}`,
        html: `<p>Welcome to ${PRODUCT_NAME}.</p>
<p><a href="${url}">Verify your email address</a> (or paste this link): ${url}</p>
<p>You'll be able to sign in once your address is verified. If you didn't create this account, ignore this email.</p>`,
      })
    } catch (err) {
      req.payload.logger.error({ err, userId }, 'accountConfirmationEmail failed')
      captureException(err, { job: ACCOUNT_CONFIRMATION_EMAIL_SLUG, userId })
      throw err
    }
    return { output: {} }
  },
}
