import type { CollectionAfterChangeHook, CollectionBeforeOperationHook } from 'payload'

import { ACCOUNT_CONFIRMATION_EMAIL_SLUG } from '../jobs/accountConfirmationEmail'
import { canEmailAccountConfirmation, usesEmailedConfirmation } from '../lib/accountConfirmation'
import { isFirstRegisterRequest } from '../lib/firstUserBootstrap'
import { readSystemFlags } from '../lib/systemFlags'
import type { User } from '../payload-types'

const SKIP_EMAIL = 'lesson3:skipAccountConfirmationEmail'

export const suppressInlineConfirmationEmail: CollectionBeforeOperationHook = ({
  args,
  operation,
  overrideAccess,
  req,
}) => {
  if (operation !== 'create' || !('data' in args)) return args
  // Preserve the Local API option and skip bootstrap, which Payload verifies after create.
  req.context[SKIP_EMAIL] =
    ('disableVerificationEmail' in args && args.disableVerificationEmail === true) ||
    (overrideAccess === true && isFirstRegisterRequest(req))
  return { ...args, disableVerificationEmail: true }
}

export const queueAccountConfirmationEmail: CollectionAfterChangeHook<User> = async ({
  doc,
  operation,
  req,
}) => {
  if (operation !== 'create' || doc._verified || req.context[SKIP_EMAIL]) return doc
  if (!canEmailAccountConfirmation()) return doc
  // Read independently so a settings query failure can fall back to approval without aborting
  // the account transaction. Queue on the account transaction so the worker only sees saved users.
  const { emailConfirmation } = await readSystemFlags(req.payload)
  if (usesEmailedConfirmation(emailConfirmation)) {
    await req.payload.jobs.queue({
      task: ACCOUNT_CONFIRMATION_EMAIL_SLUG,
      input: { userId: doc.id },
      req,
    })
  }
  return doc
}
