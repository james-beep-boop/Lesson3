/**
 * Integration coverage for the AUTH-operation rate limits (`hooks/authRateLimit.ts`, SPEC §11
 * "generation, auth"; audit 2026-07-04). Drives the real Payload operations through the Local API —
 * `payload.login` / `payload.forgotPassword` run the same `beforeOperation` hook the REST routes do
 * (verified in installed source), against the real `rate_limit_counters` table. Run only on a
 * disposable database. HTTP client isolation has separate real-network coverage.
 */
import { describe, it, beforeAll, beforeEach, afterEach, afterAll, expect, vi } from 'vitest'
import { getPayload, type Payload } from 'payload'

import config from '../../src/payload.config.js'
import { createUserVerified, deleteUserFixture } from '../helpers/fixtures.js'
import { clearLoginTargetBudget, clearRateLimitBuckets } from '../helpers/db.js'

// Per-run addresses so counters/users never collide across runs or with real users.
const RUN = `authrl-${Date.now()}`
const USER_EMAIL = `${RUN}-user@lesson3.local`
const UNKNOWN_EMAIL = `${RUN}-nobody@lesson3.local`
const PASSWORD = `pw-${RUN}-Str0ng!`

// Read budgets the way the limiter module does, so env overrides stay honoured.
const LOGIN_MAX = Number(process.env.RATE_LIMIT_LOGIN_MAX) || 20
const FORGOT_MAX = Number(process.env.RATE_LIMIT_FORGOT_PASSWORD_MAX) || 5

let payload: Payload
let userId: number | undefined

beforeAll(async () => {
  payload = await getPayload({ config })
  // createUserVerified: this spec exercises LOGIN, which 403s unverified accounts before the
  // throttle question even arises (auth.verify, 2026-07-09).
  const user = await createUserVerified(payload, {
    email: USER_EMAIL,
    password: PASSWORD,
    name: `Auth RL ${RUN}`,
  })
  userId = user.id
}, 60_000)

beforeEach(() => {
  // Each budget assertion must stay in one fixed window, even if CI runs across its boundary.
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
})

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(async () => {
  if (!payload) return
  try {
    if (userId != null) {
      // On a fresh test database this probe is Payload's auto-promoted first Site Administrator, so
      // an ordinary delete is refused and a bulk delete would swallow the refusal. The shared helper
      // is the only correct route here — its docblock has the full reasoning.
      await deleteUserFixture(payload, userId)
    }
  } finally {
    // Hashed login targets no longer contain the readable run marker.
    for (const email of [USER_EMAIL, `${RUN}-other@lesson3.local`])
      await clearLoginTargetBudget(payload, email)
    await clearRateLimitBuckets(payload, `%${RUN}%`)
  }
})

describe('login rate limit (per target identifier)', () => {
  it('allows up to the budget, then rejects with 429 — even for CORRECT credentials', async () => {
    for (let i = 0; i < LOGIN_MAX; i++) {
      const res = await payload.login({
        collection: 'users',
        data: { email: USER_EMAIL, password: PASSWORD },
      })
      expect(res.user?.email).toBe(USER_EMAIL)
    }
    await expect(
      payload.login({ collection: 'users', data: { email: USER_EMAIL, password: PASSWORD } }),
    ).rejects.toMatchObject({ status: 429 })
  })

  it('a different identifier keeps an independent budget', async () => {
    // Unknown account → the OPERATION fails (auth error), but not with the limiter's 429: the
    // budget for this fresh identifier was intact. (Also pins that a limited identifier can't
    // exhaust anyone else's budget.)
    await expect(
      payload.login({
        collection: 'users',
        data: { email: `${RUN}-other@lesson3.local`, password: 'wrong-pass-1234' },
      }),
    ).rejects.not.toMatchObject({ status: 429 })
  })
})

describe('forgot-password rate limit (per requested address; no existence oracle)', () => {
  it('spends budget for an UNKNOWN address exactly like a real one, then 429s', async () => {
    // Payload answers a forgot-password for a nonexistent account without erroring (no oracle);
    // the limiter must behave identically — budget keyed on the REQUESTED address.
    for (let i = 0; i < FORGOT_MAX; i++) {
      await payload.forgotPassword({
        collection: 'users',
        data: { email: UNKNOWN_EMAIL },
        disableEmail: true,
      })
    }
    await expect(
      payload.forgotPassword({
        collection: 'users',
        data: { email: UNKNOWN_EMAIL },
        disableEmail: true,
      }),
    ).rejects.toMatchObject({ status: 429 })
  })

  it('a real account is capped on the same budget shape', async () => {
    for (let i = 0; i < FORGOT_MAX; i++) {
      await payload.forgotPassword({
        collection: 'users',
        data: { email: USER_EMAIL },
        disableEmail: true,
      })
    }
    await expect(
      payload.forgotPassword({
        collection: 'users',
        data: { email: USER_EMAIL },
        disableEmail: true,
      }),
    ).rejects.toMatchObject({ status: 429 })
  })
})
