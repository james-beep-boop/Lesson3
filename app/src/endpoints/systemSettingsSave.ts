/**
 * The System panel's password-confirmed Save for feature flags and school details.
 * First-run setup and the operator's `scripts/set-school-name.ts` take the same settings lock.
 *
 *   POST /api/globals/system-settings/save
 *   body: { changes: { forumEnabled: boolean }, password: string, expectedUpdatedAt: string }
 *   `changes` may also hold `schoolName`, `schoolAddress`, `aresSchoolCode` and `termCorrections`
 *   (the whole list of this school's term-date changes, `lib/termDates.ts`).
 *
 * The global's `access.update` is `() => false` for everyone, Site Administrators included, so this is
 * the only way a flag changes. In order:
 *
 *   1. authorize — signed out 401, not a Site Administrator 403 (`assertSiteAdmin`);
 *   2. read a size-capped body and validate it — an explicit allowlist, never a passthrough (400/413);
 *   3. re-authenticate with the caller's password (401 wrong, 429 throttled, 503 busy) — see
 *      {@link reauthenticate};
 *   4. in ONE transaction: take the settings lock, re-read, refuse a stale `expectedUpdatedAt` (409),
 *      write on the trusted path (`overrideAccess: true`), and let `stampFlagChanges` record provenance.
 *
 * ⚑ NO ACKNOWLEDGEMENT STEP YET, and that is not an omission. The design's server-enforced, versioned
 * acknowledgement exists for transitions whose consequence is not obvious — the public library going
 * live. That flag is not saveable until it has an enforcement point (`SAVEABLE_FLAGS`), and
 * switching Discussions on or off needs no warning, so the mechanism would have no caller. It arrives
 * with the first flag that needs it.
 *
 * ⚑ THE PASSWORD NEVER REACHES A LOG. Nothing here logs the body, and errors from the login operation
 * are re-thrown with a message of our own rather than wrapped around the request.
 */
import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'
import { reauthenticate } from './reauthenticate'
import { canEmailAccountConfirmation } from '../lib/accountConfirmation'
import { parseSchoolName } from '../lib/schoolName'
import { normalizeSchoolAddress, SCHOOL_ADDRESS_HINT } from '../lib/schoolAddress'
import { ARES_SCHOOL_CODE_HINT, normalizeAresSchoolCode } from '../lib/aresSchoolCode'
import { assertFresh, takeAdvisoryLock } from '../lib/txDb'
import { checkTermCorrections, termCorrectionsOf, type TermCorrection } from '../lib/termDates'
import { termDatesToday } from '../lib/termDatesToday'
import { SAVEABLE_FLAGS, type SaveableFlag } from '../lib/systemFlagNames'
import {
  assertSiteAdmin,
  json,
  MAX_CONTROL_BODY_BYTES,
  readJsonBody,
  reassertSiteAdmin,
  requireExpectedUpdatedAt,
} from './respond'

const MAX_PASSWORD_LENGTH = 1024
const STALE_MESSAGE = 'Settings changed since you loaded them — reload before saving.'

interface SaveBody {
  changes: Partial<Record<SaveableFlag, boolean>> & {
    schoolName?: string
    schoolAddress?: string
    aresSchoolCode?: string
    termCorrections?: TermCorrection[]
  }
  password: string
  expectedUpdatedAt: string
}

/**
 * Validate an untrusted Save body. Throws `APIError` 400 on anything but the exact allowed shape.
 *
 * Exported for `tests/unit/systemSettingsSave.spec.ts`, so the allowlist is asserted directly.
 */
export function parseSaveBody(raw: unknown): SaveBody {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new APIError('Expected a JSON object.', 400)
  }
  const body = raw as Record<string, unknown>

  const { password } = body
  if (typeof password !== 'string' || password === '' || password.length > MAX_PASSWORD_LENGTH) {
    throw new APIError('Enter your password to save settings.', 400)
  }

  const expectedUpdatedAt = requireExpectedUpdatedAt(
    body.expectedUpdatedAt,
    'expectedUpdatedAt is required — reload the settings before saving.',
  )

  const rawChanges = body.changes
  if (!rawChanges || typeof rawChanges !== 'object' || Array.isArray(rawChanges)) {
    throw new APIError('Expected the settings to change.', 400)
  }
  const entries = Object.entries(rawChanges)
  if (entries.length === 0) throw new APIError('Nothing to save.', 400)
  const changes: SaveBody['changes'] = {}
  for (const [flag, value] of entries) {
    if (flag === 'schoolName') {
      try {
        changes.schoolName = parseSchoolName(value)
      } catch (e) {
        throw new APIError((e as Error).message, 400)
      }
      continue
    }
    if (flag === 'schoolAddress') {
      // Empty clears it: links then use the address the administrator's browser is using.
      const address = normalizeSchoolAddress(value)
      if (address === null) throw new APIError(SCHOOL_ADDRESS_HINT, 400)
      changes.schoolAddress = address
      continue
    }
    if (flag === 'aresSchoolCode') {
      const code = normalizeAresSchoolCode(value)
      if (!code) throw new APIError(ARES_SCHOOL_CODE_HINT, 400)
      changes.aresSchoolCode = code
      continue
    }
    if (flag === 'termCorrections') {
      // Shape and order here, before the password; the rules that need the stored dates and today
      // run again under the settings lock.
      try {
        changes.termCorrections = checkTermCorrections(value)
      } catch (e) {
        throw new APIError((e as Error).message, 400)
      }
      continue
    }
    if (!(SAVEABLE_FLAGS as readonly string[]).includes(flag)) {
      throw new APIError(`"${flag}" is not a setting that can be changed here.`, 400)
    }
    if (typeof value !== 'boolean') {
      throw new APIError(`"${flag}" must be true or false.`, 400)
    }
    changes[flag as SaveableFlag] = value
  }

  return { changes, password, expectedUpdatedAt }
}

export const saveSystemSettingsEndpoint: Endpoint = {
  path: '/save',
  method: 'post',
  handler: async (req: PayloadRequest): Promise<Response> => {
    assertSiteAdmin(req)
    const body = parseSaveBody(await readJsonBody(req, MAX_CONTROL_BODY_BYTES))
    if (body.changes.emailConfirmation && !canEmailAccountConfirmation()) {
      throw new APIError('Email is not set up on this site.', 400)
    }
    await reauthenticate(req, body.password)

    const shouldCommit = await initTransaction(req)
    try {
      // ⚑ AN ADVISORY LOCK (`ADVISORY_LOCKS.systemSettings`, `lib/txDb.ts`). The freshness check is a
      // read-then-compare followed by a separate write, so without a lock two Saves carrying the same
      // token could both pass the compare — a freshness token is not atomicity (design, "Save"). Advisory
      // rather than `FOR UPDATE` on `system_settings` because it needs no row lookup; it would also hold
      // if the singleton row were ever missing, though the `add_forum_enabled` migration now guarantees
      // the row (an earlier version of this comment gave "the row may not exist" as THE reason — true
      // only before that migration). Readers take no advisory lock, so nothing but another Save waits.
      await takeAdvisoryLock(req, 'systemSettings')
      // Password verification and waiting for the settings lock can outlive the caller's privileges.
      // Re-read the account before using the trusted writer; a demoted, disabled or deleted caller
      // must not save using the request's earlier authentication snapshot.
      await reassertSiteAdmin(req)
      // Read AFTER the lock: reading first would let two Saves with the same fresh token both pass.
      const current = await req.payload.findGlobal({
        slug: 'system-settings',
        depth: 0,
        overrideAccess: true,
        req,
      })
      assertFresh(current.updatedAt, body.expectedUpdatedAt, STALE_MESSAGE)

      const {
        schoolName,
        schoolAddress,
        aresSchoolCode,
        termCorrections: newTerms,
        ...features
      } = body.changes
      let termCorrections: TermCorrection[] | undefined
      if (newTerms) {
        try {
          termCorrections = checkTermCorrections(newTerms, {
            stored: current.termCorrections,
            today: termDatesToday(),
          })
        } catch (e) {
          throw new APIError((e as Error).message, 400)
        }
      }
      const updated = await req.payload.updateGlobal({
        slug: 'system-settings',
        data: {
          features: { ...current.features, ...features },
          ...(schoolName !== undefined ? { schoolName } : {}),
          ...(schoolAddress !== undefined ? { schoolAddress: schoolAddress || null } : {}),
          ...(aresSchoolCode !== undefined ? { aresSchoolCode } : {}),
          ...(termCorrections ? { termCorrections } : {}),
        },
        depth: 0,
        overrideAccess: true,
        req,
      })

      if (shouldCommit) await commitTransaction(req)
      return json({
        ok: true,
        updatedAt: updated.updatedAt,
        features: updated.features,
        schoolName: updated.schoolName ?? '',
        schoolAddress: updated.schoolAddress ?? '',
        aresSchoolCode: updated.aresSchoolCode ?? '',
        termCorrections: termCorrectionsOf(updated.termCorrections),
      })
    } catch (e) {
      await killTransaction(req)
      throw e
    }
  },
}
