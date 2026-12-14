/**
 * Email-a-doc endpoint (SPEC §10) — send a version's export zip to any address, server-side.
 *
 *   POST /api/lesson-bundle-versions/:id/email   body: { to: string }
 *   Query: `?as=docx|pdf` — the same axis (and parser) as export.
 *
 * And the same for presentations (issue 654), with the same flow (`emailHandler`): one presentation
 * (`POST /api/decks/:id/email`) or all of a plan version's as one ZIP
 * (`POST /api/lesson-plan-presentations/:id/email`). Each reads what it sends with the caller's
 * access exactly as the matching download does.
 *
 * Same READ gate + spec resolution as export (`authorizeVersionExportRequest`); the send itself is
 * async — the endpoint validates + enqueues `emailVersionArtifact` and returns 202 {queued}. The
 * contract is "queued", not "delivered" (failures are logged + retained on the payload-jobs row).
 *
 * Guardrails, since this makes our server originate mail to arbitrary recipients on a user's
 * behalf: the 'email' rate bucket is a strict per-user DAILY cap (checked FIRST, so invalid
 * requests spend budget too — probing is not free); the recipient must parse as a single plausible
 * address (no CR/LF → no header smuggling); the body template names the requesting user, so every
 * outbound mail is attributable. Deliberately NO dedupe (unlike export-prepare): sending the same
 * document twice is a legitimate intent, and the daily cap bounds the volume.
 */
import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { json, readJsonBody, MAX_CONTROL_BODY_BYTES } from './respond'
import { authorizeVersionExportRequest } from './exportAuth'
import { authorizeDeckRequest } from './downloadDeck'
import { planDeckUsageTargets, readablePlanDecks } from './downloadPlanDecks'
import { enforceSharedRateLimit, enforceUserRateLimit } from '../lib/rateLimit'
import { parseRecipientEmail } from '../lib/emailAddress'
import {
  EMAIL_VERSION_ARTIFACT_SLUG,
  type EmailVersionArtifactInput,
} from '../jobs/emailVersionArtifact'
import type { User } from '../payload-types'
import { isStaffUser } from '../access'
import { relId } from '../lib/relId'
import { countUsage, lessonIdAt, type UsageTarget } from '../lib/usageCounts'

/**
 * Read and validate the recipient, refusing an honestly declared oversized body before it is
 * buffered.
 *
 * ⚑ The per-user daily `email` bucket is spent BEFORE this runs, and that ordering is deliberate
 * (probing must not be free) — but a rate limit bounds how OFTEN a body may arrive, never how large
 * one may be. Five permitted requests a day are still five unbounded allocations without the ceiling,
 * which is what this endpoint had until 2026-08-16.
 *
 * Exported for `tests/unit/jsonBodyCeiling.spec.ts`, so the guard can be asserted without a database,
 * a queue, or a served app.
 */
export async function readEmailRecipient(req: PayloadRequest): Promise<string> {
  const body = await readJsonBody<{ to?: unknown }>(req, MAX_CONTROL_BODY_BYTES)
  const to = parseRecipientEmail(body?.to)
  if (!to) throw new APIError('A valid recipient email address ("to") is required.', 400)
  return to
}

/** What an email sends: the job input apart from the recipient and the sender. */
type EmailTarget = Omit<EmailVersionArtifactInput, 'to' | 'requestedByUserId' | 'requestedByName'>

/** What an email sends, and what it counts once queued (usage counts, issue 877). */
type AuthorizedEmail = { target: EmailTarget; usage: UsageTarget[] }

/**
 * The one email flow, for a lesson plan and for presentations (issue 654): the same order of checks,
 * rate limits, SMTP gate and job. Only `authorize` differs: it reads what is to be sent with the
 * caller's access and throws the request's 400/401/404.
 */
function emailHandler(
  authorize: (req: PayloadRequest) => Promise<AuthorizedEmail>,
): (req: PayloadRequest) => Promise<Response> {
  return async (req) => {
    if (!isStaffUser(req.user)) throw new APIError('Unauthorized', 401)

    const limited = await enforceUserRateLimit(req, 'email')
    if (limited) return limited

    const to = await readEmailRecipient(req)

    // Authorize (READ gate + spec) BEFORE spending the SHARED caps. The per-user cap above is the
    // deliberate anti-probe deterrent (a probe costs the prober their own budget), but the pooled
    // caps must not be — otherwise an authenticated user could POST a valid `to` against a version
    // they can't read and burn another recipient's daily quota, or the site-wide ceiling, without
    // any mail ever being queued (Codex audit 2026-07-03).
    const { target, usage } = await authorize(req)

    // Abuse controls above the per-user cap (Codex audit 2026-07-02): one address may only receive
    // so much from us per day (shared across senders), and the site has a global daily ceiling —
    // many accounts (or a compromised account farm) can't turn us into a mail cannon. Keyed by the
    // lowercased recipient so case games don't mint fresh budgets. Spent only once the request is
    // authorized, so they can't be exhausted by unauthorized probes.
    const recipientLimited = await enforceSharedRateLimit(
      req,
      'emailRecipient',
      to.toLowerCase(),
      'This recipient has reached their daily email limit — please try again tomorrow.',
    )
    if (recipientLimited) return recipientLimited
    const globalLimited = await enforceSharedRateLimit(
      req,
      'emailGlobal',
      'all',
      'The site-wide daily email limit has been reached — please try again tomorrow.',
    )
    if (globalLimited) return globalLimited

    // SMTP gate — checked last so validation errors (400), auth failures (401/404), and rate
    // limits (429) are still returned for otherwise-invalid requests without SMTP configured.
    // Callers that reach here have a valid, authorized request; telling them 503 rather than
    // silently queuing a job that will never deliver is the honest response.
    if (!process.env.SMTP_HOST?.trim()) {
      return json({ error: 'Email is not configured on this installation.' }, 503)
    }

    const user = req.user as User
    const input: EmailVersionArtifactInput = {
      ...target,
      to,
      // Durable audit trail (Codex audit 2026-07-02): the ID is the stable attribution for this
      // data-egress path (names are neither stable nor unique); both live on the retained
      // payload-jobs row and in the task's structured logs.
      requestedByUserId: user.id,
      requestedByName: user.name ?? 'A colleague',
    }
    await req.payload.jobs.queue({ task: EMAIL_VERSION_ARTIFACT_SLUG, input, req })
    await countUsage(req.payload, user, 'emailed', usage)

    return json({ state: 'queued', to }, 202)
  }
}

export const emailVersionEndpoint: Endpoint = {
  path: '/:id/email',
  method: 'post',
  handler: emailHandler(async (req) => {
    const { version, spec } = await authorizeVersionExportRequest(req)
    const planId = relId(version.lessonPlan)
    return {
      target: { versionId: Number(version.id), kind: spec.kind },
      usage: planId == null ? [] : [{ planId }],
    }
  }),
}

/**
 * POST /api/decks/:id/email?planVersion=&deckVersion=&as=pdf|pptx — one presentation version, with
 * the same read checks as its download (`authorizeDeckRequest`).
 */
export const emailDeckEndpoint: Endpoint = {
  path: '/:id/email',
  method: 'post',
  handler: emailHandler(async (req) => {
    const as = req.query?.as
    if (as !== 'pdf' && as !== 'pptx') throw new APIError('Choose PowerPoint or PDF.', 400)
    const { version, planVersion, planId, deck } = await authorizeDeckRequest(req)
    return {
      target: { versionId: planVersion.id, kind: as, deckVersionId: version.id },
      usage: [{ planId, lessonId: lessonIdAt(planVersion, deck.lessonNumber) }],
    }
  }),
}

/**
 * POST /api/lesson-plan-presentations/:id/email?as=pdf|pptx — every Official presentation of a plan
 * version as one ZIP, with the same read checks as the ZIP download (`readablePlanDecks`). The job is
 * given the deck versions checked here, so it sends nothing the caller could not read.
 */
export const emailPlanDecksEndpoint: Endpoint = {
  path: '/lesson-plan-presentations/:id/email',
  method: 'post',
  handler: emailHandler(async (req) => {
    const decks = await readablePlanDecks(req)
    const { planVersion, kind, entries } = decks
    return {
      target: {
        versionId: planVersion.id,
        kind,
        deckVersionIds: entries.map(({ version }) => version.id),
        deckLessonNumbers: entries.map(({ deck }) => deck.lessonNumber),
      },
      usage: planDeckUsageTargets(decks),
    }
  }),
}
