import {
  APIError,
  commitTransaction,
  Forbidden,
  initTransaction,
  killTransaction,
  registerFirstUserOperation,
  type Endpoint,
} from 'payload'
import { generatePayloadCookie } from 'payload/shared'

import { ARES_SCHOOL_CODE_HINT, normalizeAresSchoolCode } from '../lib/aresSchoolCode'
import { hasRegisteredUsers } from '../lib/firstUserBootstrap'
import { EMAIL_ADDRESS_HINT, parseRecipientEmail } from '../lib/emailAddress'
import { linkIsLoopback } from '../lib/emailLinkBase'
import { parseSchoolName } from '../lib/schoolName'
import { normalizeSchoolAddress, SCHOOL_ADDRESS_HINT } from '../lib/schoolAddress'
import { takeAdvisoryLock } from '../lib/txDb'
import { hasJsonContentType, json, MAX_CONTROL_BODY_BYTES, readJsonBody } from './respond'

/** Exported for `tests/unit/schoolSetupBody.spec.ts`. */
export function parseSetupBody(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new APIError('Fill in the school and administrator details.', 400)
  }
  const body = raw as Record<string, unknown>
  let schoolName: string
  try {
    schoolName = parseSchoolName(body.schoolName ?? '')
  } catch (error) {
    throw new APIError((error as Error).message, 400)
  }
  if (!schoolName) throw new APIError('Enter the school name.', 400)
  const aresSchoolCode = normalizeAresSchoolCode(body.aresSchoolCode)
  if (!aresSchoolCode) throw new APIError(ARES_SCHOOL_CODE_HINT, 400)
  // Offline or Online school (issue 897): the form's first question, so it is always sent.
  const { onlineSchool } = body
  if (typeof onlineSchool !== 'boolean')
    throw new APIError('Choose Offline school setup or Online school setup.', 400)
  // The address this browser opened setup at (issue 979). Optional; checked as on Save. A
  // loopback one is dropped, because no other device can open it.
  const schoolAddress = normalizeSchoolAddress(body.schoolAddress ?? '')
  if (schoolAddress === null) throw new APIError(SCHOOL_ADDRESS_HINT, 400)

  const { name, email, password, passwordAgain } = body
  if (typeof name !== 'string' || !name.trim()) throw new APIError('Enter your name.', 400)
  if (typeof email !== 'string' || !email.trim())
    throw new APIError('Enter your email address.', 400)
  // Payload's own email check would refuse it later with a message the page cannot use.
  const address = parseRecipientEmail(email)
  if (!address) throw new APIError(EMAIL_ADDRESS_HINT, 400)
  if (typeof password !== 'string' || !password.trim() || password.length < 8) {
    throw new APIError('Use at least 8 characters for the password.', 400)
  }
  if (password.length > 1024)
    throw new APIError('Use at most 1024 characters for the password.', 400)
  if (password !== passwordAgain) throw new APIError('Passwords do not match.', 400)

  return {
    schoolName,
    aresSchoolCode,
    onlineSchool,
    schoolAddress: schoolAddress && !linkIsLoopback(schoolAddress) ? schoolAddress : null,
    userData: { name: name.trim(), email: address, password },
  }
}

/** Shadows Payload's REST handler while reusing its create, verification and login operation. */
export const schoolSetupEndpoint: Endpoint = {
  path: '/first-register',
  method: 'post',
  handler: async (req) => {
    if (await hasRegisteredUsers(req.payload, req)) throw new Forbidden(req.t)
    // Cross-origin HTML forms cannot send JSON or open a session through this route.
    if (!hasJsonContentType(req.headers)) throw new APIError('Expected a JSON request.', 400)
    const { schoolName, aresSchoolCode, onlineSchool, schoolAddress, userData } = parseSetupBody(
      await readJsonBody(req, MAX_CONTROL_BODY_BYTES),
    )
    if (!(await initTransaction(req))) throw new Error('School setup requires its own transaction')
    try {
      // The native operation joins this transaction. The advisory lock taken by
      // grantSiteAdminToFirstUser then stays held through sign-in and the settings write.
      const collection = req.payload.collections.users
      const { user, token, exp } = await registerFirstUserOperation<'users'>({
        collection,
        data: userData,
        req,
      })
      if (!user || !token) throw new Error('Payload first-register returned no signed-in user')

      await takeAdvisoryLock(req, 'systemSettings')
      // The other switches keep their stored values; only Offline or Online is chosen here.
      const current = await req.payload.findGlobal({
        slug: 'system-settings',
        depth: 0,
        overrideAccess: true,
        req,
      })
      await req.payload.updateGlobal({
        slug: 'system-settings',
        data: {
          schoolName,
          aresSchoolCode,
          features: { ...current.features, onlineSchool },
          // Filled in only when empty (issue 979).
          ...(!current.schoolAddress && schoolAddress ? { schoolAddress } : {}),
          setupBy: user.id,
          setupAt: new Date().toISOString(),
        },
        overrideAccess: true,
        req,
      })

      const cookie = generatePayloadCookie({
        collectionAuthConfig: collection.config.auth,
        cookiePrefix: req.payload.config.cookiePrefix ?? 'payload',
        token,
      })
      const response = json(
        { user, token, exp, message: req.t('authentication:successfullyRegisteredFirstUser') },
        200,
        { 'Cache-Control': 'no-store', 'Set-Cookie': cookie },
      )
      await commitTransaction(req)
      return response
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  },
}
