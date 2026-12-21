'use client'

/**
 * `useEditRecovery` — the client half of unsaved-edit durability (design §5).
 *
 * Owns the session: `start` on unlock, a debounced capture while the form is dirty, a flush on blur
 * and before token expiry, and the pre-save sequence. `LessonControls` wires it up and renders the
 * indicator; every fetch to the recovery endpoints lives here.
 *
 * ⚑ **`start` follows the ACTUAL UNLOCK, never the Edit click.** At ≤640px the Edit button opens the
 * narrow-screen dialog and does not unlock, and `?edit=1` is deliberately neutralised on load by the
 * once-on-mount guard. Starting on intent would mint sessions for teachers on phones who cannot type
 * into them, and consume their per-user active-capture cap doing it.
 *
 * ⚑ **NOTHING IS PERSISTED IN THE BROWSER** — no `localStorage`, no `sessionStorage`. That is not an
 * omission; it is what makes matrix case 5 true (a different user on the same browser sees nothing).
 * The server keys every operation on `req.user.id` and gives the client nowhere to name another user;
 * a client-side cache would hand back exactly what that design removed. Shared school machines are the
 * deployment this protects (SPEC §13).
 *
 * ⚑ **One in-flight capture at a time.** Two overlapping captures would send the same
 * `expectedRevision` twice: the first advances it, the second 409s against a conflict it caused
 * itself. `inFlight` is the single-flight guard and the pre-save sequence awaits it before capturing.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { withDeadline } from './deadline'
import type { Registration } from './flushRegistry'
import { planSeries, type VersionSeries } from '../../lib/versionSeries'
import { captureAnchors } from '../../lib/editRecovery/projection'
import {
  classifyResponse,
  fingerprint,
  offerKind,
  planSave,
  statusForOutcome,
  type CaptureOutcome,
  type OfferedCapture,
  type RecoveryStatus,
  type RecoveryToken,
  type SavePlan,
} from './protocol'

/**
 * Idle debounce before a capture (design §5: "~8 s idle, plus on blur").
 *
 * Exported so `tests/unit/useEditRecovery.spec.tsx` advances the REAL debounce rather than a copy of
 * the number — a copy makes every timing test describe a scenario it no longer exercises the moment
 * this changes.
 */
export const CAPTURE_DEBOUNCE_MS = 8_000

/**
 * How long the entry lookup may take before we give up and let the teacher work.
 *
 * ⚑ Bounded because `resolving` now SUPPRESSES CAPTURE — a read that never answers would otherwise
 * leave the session with no backup at all, silently, for as long as the editor stays open. Giving up
 * is the right failure: not offering a capture back is a much smaller harm than not taking one.
 */
export const ENTRY_LOOKUP_TIMEOUT_MS = 10_000

/**
 * How long to wait before asking again after the entry lookup FAILED (the `unchecked` phase).
 * Exported for the same reason as the debounce: the tests advance the real value.
 */
export const ENTRY_RETRY_MS = 15_000

/**
 * How long one CAPTURE may take before it is abandoned.
 *
 * ⚑ Bounded for a different reason than the lookup above, and a worse one. A capture that never
 * settles holds `inFlight` forever — so every later capture returns that same pending promise and no
 * further backup is ever taken — and `prepareForSave` AWAITS `inFlight`, so the teacher's SAVE waits
 * on it too, until the browser's own network timeout minutes later. The feature would be blocking the
 * very operation it exists to protect.
 *
 * An abandoned capture classifies as `indeterminate`, which `planSave` already handles by saving
 * tokenless — the same path a dropped connection takes.
 */
export const CAPTURE_TIMEOUT_MS = 20_000

/** Cancel a timer held in a ref, and forget it. A no-op when none is pending. */
const clearRef = (ref: { current: ReturnType<typeof setTimeout> | null }): void => {
  if (ref.current) clearTimeout(ref.current)
  ref.current = null
}

/**
 * What a just-opened editor found waiting for it.
 *
 * `resolving` is a real state, not a loading detail: the form stays LOCKED through it. If typing
 * could begin before the answer arrived, applying a restore would `reset` the form and destroy those
 * keystrokes — so entry is a small state machine and this is its middle.
 */
export type RecoveryEntry =
  | { phase: 'idle' }
  | { phase: 'resolving' }
  /**
   * The lookup for an earlier draft FAILED (error or timeout), so we do not know whether one exists.
   *
   * ⚑ NOT THE SAME AS `clear`, and treating it as `clear` lost work (audit 2026-10-17). `start` had
   * already resumed the row, so this session's token was current for it: the next capture REPLACED
   * the earlier draft without the teacher ever seeing the restore decision, and the stale-revision
   * fence could not help because nothing was stale. Here editing stays available, but no capture
   * is written and nothing is retired until the lookup succeeds — it is retried every
   * {@link ENTRY_RETRY_MS} — and the indicator says the session is not being saved as a draft.
   */
  | { phase: 'unchecked' }
  | { phase: 'clear' }
  | {
      phase: 'offer'
      capture: OfferedCapture
      token: RecoveryToken | null
      readOnly: boolean
      /**
       * How each captured key is named and ordered, sampled from the LIVE document at the moment the
       * offer opened.
       *
       * ⚑ Sampled ONCE, here, rather than derived during render. The caller used to compute it in
       * JSX, which meant rebuilding the entire form document — `reduceFieldsToValues` over every
       * field path, ~600 KB on the largest plan — on every render while the offer was open, and that
       * includes the renders the restore itself causes (`setRestoring`, then a batch from `reset`),
       * so it ran repeatedly during the one interaction the user is waiting on.
       *
       * Sampling here is also more correct: the anchors describe the document as it was when the
       * offer was made, which by design must not change while the offer is undecided.
       */
      anchors: { key: string; heading: string }[]
    }

/**
 * What "Save as draft" found (SPEC §5, 2026-10-17).
 *
 * `kept` carries the token of the server-confirmed capture. Its timestamp gives the retention date,
 * and its generation and revision identify the exact draft the teacher saved.
 */
export type KeepResult =
  | { kind: 'kept'; token: RecoveryToken }
  | { kind: 'notKept'; reason: 'unavailable' | 'conflict' | 'failed' }

export type UseEditRecovery = {
  status: RecoveryStatus
  entry: RecoveryEntry
  /** Call when the form ACTUALLY unlocks. Idempotent; a second call while active is a no-op. */
  start: () => void
  /** Pause, drain, capture, and report how the save should proceed. */
  prepareForSave: () => Promise<SavePlan>
  /**
   * Make sure the work on screen is stored, without saving a version — the "Save as draft" button.
   * Resolves `kept` only when the server has confirmed THIS content.
   */
  keepForLater: () => Promise<KeepResult>
  /**
   * Delete the stored draft for this session — the "Discard changes" button. Resolves true when
   * nothing is left stored; false when a draft may remain (refused, failed, or no session).
   */
  discardDraft: () => Promise<boolean>
  /** Adopt the token a successful save-as-new returned (retirement advances it one last time). */
  adoptToken: (token: RecoveryToken | null | undefined) => void
  /** Dismiss the offer and begin editing, leaving the capture untouched. */
  keepOffer: () => void
  /**
   * Discard the offered capture — retires it server-side — and begin editing. Resolves false, with
   * the offer still open, when the draft could not be discarded.
   */
  discardOffer: () => Promise<boolean>
}

export function useEditRecovery(args: {
  versionId: string | number
  collection?: VersionSeries['versions']
  /** True only when the form is genuinely unlocked and editable by this user. */
  active: boolean
  /** True while the form is dirty. */
  modified: boolean
  /**
   * A value whose IDENTITY changes on every edit — pass Payload's form-state object.
   *
   * ⚑ `modified` alone cannot drive the debounce. It is a BOOLEAN: it flips false→true on the first
   * keystroke and then never changes again, so an effect depending on it schedules exactly one
   * capture per editing session and every keystroke after the first is never backed up. That defect
   * survives the obvious manual test — type once, wait, see it captured — and only shows up when
   * someone keeps typing, which is the entire use case.
   */
  changeSignal: unknown
  /** The live form document. Called at capture time so the snapshot is never stale. */
  getCombineContext?: () => import('../../lib/combine/draft').CombineContext | null
  getDocument: () => Record<string, unknown>
  /** Registers the pre-expiry flush; see `flushRegistry`. */
  registerFlush: (entry: Registration) => () => void
}): UseEditRecovery {
  const {
    versionId,
    collection = planSeries.versions,
    active,
    modified,
    changeSignal,
    getDocument,
    getCombineContext,
    registerFlush,
  } = args

  const [status, setStatus] = useState<RecoveryStatus>({ kind: 'off' })
  const [entry, setEntry] = useState<RecoveryEntry>({ phase: 'idle' })
  /**
   * Set once `start` has a token. STATE, not the ref below, because the debounce effect has to
   * re-run when it becomes true: a user who starts typing before `start` resolves would otherwise
   * never get a capture scheduled at all, since the effect saw a null token and returned.
   */
  const [ready, setReady] = useState(false)

  /**
   * Everything scoped to ONE editing session, in one cell with one reset.
   *
   * ⚑ Grouped deliberately. As four separate refs, "leaving edit mode ends the session" cleared three
   * of them and left `oversized` alive into the next unlock of the same mount — not because that line
   * was hard to write, but because nothing said what ending a session is supposed to clear. Now
   * `endSession` is the answer, and the next piece of session state is added inside this object.
   *
   * `inFlight` and `timer` are deliberately NOT here: they are transport- and timer-scoped, torn down
   * on their own schedule, and folding them in would make `endSession` cancel work it does not own.
   */
  const session = useRef<{
    token: RecoveryToken | null
    started: boolean
    /** Fingerprint of a request the server refused as too large; never resent unchanged. */
    oversized: string | null
    /**
     * Epoch-ms before which no capture may be attempted, set from a 429's `Retry-After`.
     *
     * ⚑ PROTOCOL STATE, not a timer. Backoff previously lived in the debounce timer, which meant
     * every other path silently cancelled it: the next keystroke cleared it via the debounce
     * cleanup, the pre-expiry flush cleared it outright, and `prepareForSave` fired a fresh capture
     * immediately after an in-flight 429. The limiter had told us how long to wait and we then hit
     * it three different ways. As a deadline, EVERY capture entry point observes it, because they
     * all go through `captureOnce`.
     */
    retryNotBefore: number
  }>({ token: null, started: false, oversized: null, retryNotBefore: 0 })

  /**
   * The entry phase, mirrored for the capture path.
   *
   * ⚑ A REF as well as state because `captureOnce` must read it without being re-created — and because
   * what it guards is destructive. While an offer is unresolved the stored capture is the only copy of
   * a previous session's work; a debounce tick that fired during `resolving` would overwrite it with
   * the current form and the teacher would never learn what was lost.
   */
  const entryPhase = useRef<RecoveryEntry['phase']>('idle')

  /**
   * The ONLY way the entry phase changes — ref and state together.
   *
   * ⚑ Wrapped rather than "remember to set both at each of the eleven call sites". The ref is what
   * stops a capture destroying an unread offer; a single site that updated only the state would
   * reopen that hole silently, with nothing to catch it.
   */
  /**
   * Is the earlier draft still unresolved — not yet looked up, offered and undecided, or the lookup
   * failed? While it is, the stored row may hold work the teacher has not seen, so nothing may write
   * over it or retire it.
   *
   * ⚑ ONE owner for a predicate every write guard depends on — this file already states the rule
   * against a "second weaker copy of that predicate" for the token/active/modified test. A new entry
   * phase, or a rename, must not have to be caught in several places. (Named `offerUnresolved` until
   * the `unchecked` phase joined it, 2026-10-17.)
   */
  const entryUnresolved = useCallback(
    () =>
      entryPhase.current === 'resolving' ||
      entryPhase.current === 'offer' ||
      entryPhase.current === 'unchecked',
    [],
  )

  const enterPhase = useCallback((next: RecoveryEntry) => {
    entryPhase.current = next.phase
    setEntry(next)
  }, [])

  const inFlight = useRef<Promise<CaptureOutcome> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Backoff retry, held apart from `timer` so the debounce's cleanup cannot cancel it. */
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** The next entry lookup after a failed one (the `unchecked` phase). Session-scoped like the rest. */
  const entryRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /**
   * Bumped whenever the session this hook is serving changes — deactivation, or a different version.
   *
   * ⚑ Resetting refs does NOT cancel requests already in flight. Without this, Cancel-then-Edit (or
   * navigating between versions while active) lets a `start` or `capture` response from the OLD
   * session land afterwards and install its token over the new one — at which point every subsequent
   * write 409s against a row the user cannot see. Each request captures the epoch it began in and
   * discards its own result if that has moved on.
   */
  const epoch = useRef(0)

  // Refs mirroring props, so the registered flush and the timers read CURRENT values rather than the
  // closure they were created in. ⚑ Assigned in an effect, not during render: writing a ref while
  // rendering is a React rule violation (and the lint enforces it), because a render may be discarded.
  const live = useRef({ active, modified, getDocument, getCombineContext, versionId, changeSignal })
  useEffect(() => {
    live.current = { active, modified, getDocument, getCombineContext, versionId, changeSignal }
  })

  /**
   * The `changeSignal` identity whose content the server has CONFIRMED it stored.
   *
   * ⚑ Snapshotted when the request body is built, not when the response arrives, and only promoted on
   * an `ok`. That ordering is the whole point: an edit made WHILE a capture is in flight leaves this
   * pointing at the older signal, so the work is correctly reported unsafe. Promoting on response
   * would mark content safe that was never sent.
   */
  const capturedSignal = useRef<unknown>(null)

  const clearTimer = useCallback(() => clearRef(timer), [])

  /** Every timer — session teardown only. The debounce alone must never cancel a backoff. */
  const clearAllTimers = useCallback(() => {
    clearTimer()
    clearRef(retryTimer)
    clearRef(entryRetryTimer)
  }, [clearTimer])

  /** One capture attempt. Returns the classified outcome; never throws. */
  /** The recovery endpoints for the version this hook is serving. */
  const recoveryUrl = useCallback(
    (suffix = '') => `/api/${collection}/${live.current.versionId}/recovery${suffix}`,
    [collection],
  )

  const captureOnce = useCallback(async (): Promise<CaptureOutcome> => {
    const mine = epoch.current
    const held = session.current.token
    if (!held) return { kind: 'definite', reason: 'rejected' }

    // ⚑ NOTHING is captured while an offer is unresolved. Until the teacher has decided, the stored
    // capture is the only copy of the previous session's work, and a capture now would replace it with
    // whatever is on screen — destroying the offer before it was read.
    //
    // ⚑ This does NOT rely on the form being locked, and must not. Payload 3.85.1's `useField()`
    // derives its `disabled` from `processing || initializing` ONLY — verified in installed source —
    // so `useForm().setDisabled` gates SUBMISSION, not field editability. The prompt is a portalled
    // modal with a focus trap, which is the interaction barrier; this is the guarantee underneath it,
    // and it holds whether or not any of that works.
    if (entryUnresolved()) return { kind: 'definite', reason: 'rejected' }

    // The single gate every caller passes through — debounce, blur, pre-expiry flush and the
    // pre-save flush alike. Refusing here is what makes the limiter's instruction actually binding.
    const waitMs = session.current.retryNotBefore - Date.now()
    if (waitMs > 0) {
      return { kind: 'definite', reason: 'rateLimited', retryAfterSec: Math.ceil(waitMs / 1000) }
    }

    const document = live.current.getDocument()
    // Snapshotted alongside the document it describes — see `capturedSignal`.
    const sentSignal = live.current.changeSignal
    const body = JSON.stringify({
      generation: held.generation,
      expectedRevision: held.revision,
      combineContext: live.current.getCombineContext?.(),
      document,
    })

    // A request the server already refused as too large is not resent unchanged — that would burn the
    // rate-limit budget every debounce tick for the rest of the session, to be refused identically.
    //
    // ⚑ Hashed ONLY once a 413 has actually happened. Fingerprinting a ~550 KB body costs about as
    // much as the `JSON.stringify` above it, and in the common case — no 413 all session — the result
    // was computed and thrown away, doubling the synchronous work before every capture.
    if (session.current.oversized !== null && session.current.oversized === fingerprint(body)) {
      return { kind: 'definite', reason: 'tooLarge' }
    }

    try {
      const outcome = await withDeadline(CAPTURE_TIMEOUT_MS, async (signal) => {
        const res = await fetch(recoveryUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body,
          signal,
        })
        const parsed = (await res.json().catch(() => null)) as { token?: RecoveryToken } | null
        return classifyResponse(res.status, parsed, res.headers.get('Retry-After'))
      })
      // The session moved on while this was in flight; its result belongs to nobody.
      if (epoch.current !== mine) return { kind: 'indeterminate' }
      if (outcome.kind === 'ok') {
        session.current.token = outcome.token
        session.current.oversized = null
        // The server has this exact content. Anything typed since sending leaves the LIVE signal
        // different from this one, which is precisely how the safety probe stays honest.
        capturedSignal.current = sentSignal
      }
      if (outcome.kind === 'definite' && outcome.reason === 'tooLarge') {
        session.current.oversized = fingerprint(body)
      }
      if (outcome.kind === 'definite' && outcome.reason === 'rateLimited') {
        session.current.retryNotBefore = Date.now() + (outcome.retryAfterSec ?? 30) * 1000
      }
      return outcome
    } catch {
      // Network error, abort, timeout — the request may or may not have committed.
      return { kind: 'indeterminate' }
    }
  }, [recoveryUrl, entryUnresolved])

  /** Capture, honouring the single-flight guard. Callers await the SAME promise. */
  const capture = useCallback(async (): Promise<CaptureOutcome> => {
    if (inFlight.current) return inFlight.current
    const run = captureOnce().finally(() => {
      // ⚑ Only if it is still OURS. An unconditional clear let a capture from an abandoned session
      // settle and release the guard belonging to the CURRENT one — after which a second flush
      // could overlap it on the same `expectedRevision` and 409 against itself.
      if (inFlight.current === run) inFlight.current = null
    })
    inFlight.current = run
    return run
  }, [captureOnce])

  /**
   * A capture driven by the debounce or by blur: updates the indicator, schedules backoff.
   *
   * ⚑ A NAMED function expression, so the backoff timer can re-enter it by name. The obvious
   * alternatives are both worse: referencing the `const` inside its own initialiser is a
   * use-before-declaration, and routing through a `useRef` adds a mutable cell whose only job is to
   * point at the function beside it.
   */
  /**
   * Is the unsaved work in THIS editor stored, as of right now?
   *
   * ⚑ Synchronous and evaluated at the moment of the question, because its caller destroys work on the
   * answer. Nothing dirty is trivially safe. Otherwise the content on screen is safe only if the last
   * CONFIRMED capture was of this very content — which an edit during a flush, or an edit two seconds
   * before the deadline that the 8-second debounce cannot reach, makes false.
   */
  const isSafe = useCallback(
    () =>
      !live.current.active ||
      !live.current.modified ||
      (capturedSignal.current !== null && capturedSignal.current === live.current.changeSignal),
    [],
  )

  const captureAndReport = useCallback(
    /** Capture and paint the verdict. Whether the work is SAFE is answered by `isSafe`, not here. */
    async function run(): Promise<void> {
      if (!session.current.token || !live.current.active || !live.current.modified) return
      // ⚑ The entry gate refuses captures ON PURPOSE while an offer is unresolved, and that refusal
      // must not be REPORTED as one. `captureOnce` returns the same `rejected` outcome the server's
      // own refusals produce, which `statusForOutcome` paints as "NOT backed up: could not reach the
      // server" — so a debounce tick landing during `resolving` or `offer` told the teacher their work
      // was not being saved when nothing had gone wrong. Reachable both ways: fields are not
      // read-only while an offer is open (DECISIONS 2026-08-07 i), so typing restarts the debounce;
      // and the 10 s lookup bound is longer than the 8 s debounce, so a slow lookup meets it too.
      if (entryUnresolved()) return
      // ⚑ Nothing to send when the server already has this exact content. Covers the blur and
      // visibilitychange flushes and the 429 retry — `modified` cannot stop them, being Payload's
      // touched flag, which flips once and never clears. Without this, every alt-tab re-serialised
      // the whole ~600 KB document, uploaded it, advanced the server revision and spent rate-limit
      // budget to store bytes already stored. It cannot suppress a NEEDED capture: `capturedSignal`
      // is promoted only on `ok`, so any other outcome leaves `isSafe()` false. The save path goes
      // through `capture()` directly and is unaffected.
      if (isSafe()) return
      const mine = epoch.current
      setStatus({ kind: 'saving' })
      const outcome = await capture()
      // The session moved on while this was in flight — reporting now would paint a stale verdict
      // over whatever the current one is showing.
      if (epoch.current !== mine) return
      setStatus(statusForOutcome(outcome))
      if (outcome.kind === 'definite' && outcome.reason === 'rateLimited') {
        // Its OWN timer: the debounce's cleanup runs on every edit and would otherwise cancel this,
        // leaving the user on "retrying in Ns" with nothing scheduled to retry (matrix case 13).
        clearRef(retryTimer)
        retryTimer.current = setTimeout(() => void run(), (outcome.retryAfterSec ?? 30) * 1000)
      }
    },
    // `clearTimer` is gone from here deliberately: backoff now owns `retryTimer`, and this function
    // no longer touches the debounce at all.
    [capture, isSafe, entryUnresolved],
  )

  /**
   * POST `/recovery/start` and install the token it returns.
   *
   * ⚑ Extracted so DISCARD can reuse it. `retire` sets `retired_at`, and `capture` requires
   * `retired_at IS NULL` — so after a discard the row is dormant and EVERY later capture 409s, for the
   * rest of the editing session. Adopting the token the DELETE returns does not help: the token is
   * fine, the ROW is retired. `start` is the only operation that reactivates it (its `ON CONFLICT`
   * clears `retired_at` and bumps the generation), which is exactly the "a new session begins" step
   * the discard represents.
   *
   * Resolves true when a usable token is installed.
   */
  const requestStart = useCallback(
    async (mine: number): Promise<boolean> => {
      // ⚑ Bounded like every other recovery request. A `start` that never settles leaves `ready`
      // false forever, so the debounce effect never schedules anything: the session takes NO backups
      // at all while the indicator sits on "starting". Same class of harm the entry lookup's bound
      // exists to prevent, one call earlier in the same block — and it had no bound until this.
      const { res, body } = await withDeadline(ENTRY_LOOKUP_TIMEOUT_MS, async (signal) => {
        const r = await fetch(recoveryUrl('/start'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: '{}',
          signal,
        })
        // Parsed INSIDE the deadline: `fetch` resolves on headers, so a stalled body would otherwise
        // be unbounded — the same half-bound this file just fixed for capture.
        return { res: r, body: r.ok ? ((await r.json()) as { token?: RecoveryToken }) : null }
      })
      if (epoch.current !== mine) return false
      if (res.status === 409) {
        // At the per-user active-capture cap. Editing proceeds normally — refusing to let someone
        // work because their backup quota is full would be a worse failure than no backup — but the
        // indicator says so and the save sends no token.
        setStatus({ kind: 'unavailable', reason: 'atCapacity' })
        return false
      }
      if (!res.ok) {
        setStatus({ kind: 'unavailable', reason: 'failed' })
        return false
      }
      // Re-checked after the body: reading a response is itself a suspension point, and an
      // abandoned session must not install a token over the live one.
      if (epoch.current !== mine) return false
      if (!body?.token) {
        setStatus({ kind: 'unavailable', reason: 'failed' })
        return false
      }
      session.current.token = body.token
      setReady(true)
      setStatus({ kind: 'idle' })
      return true
    },
    [recoveryUrl],
  )

  /**
   * Read the stored draft and say which phase it calls for: `clear` or `offer`. Null when the lookup
   * failed (error, timeout, or a refusal), so the caller decides what not knowing means.
   */
  const readEntry = useCallback(async (): Promise<RecoveryEntry | null> => {
    try {
      const { offer, offered } = await withDeadline(ENTRY_LOOKUP_TIMEOUT_MS, async (signal) => {
        const r = await fetch(recoveryUrl(), {
          method: 'GET',
          credentials: 'same-origin',
          signal,
        })
        return {
          offer: r,
          offered: r.ok
            ? ((await r.json()) as { capture: OfferedCapture | null; token?: RecoveryToken })
            : { capture: null },
        }
      })
      if (!offer.ok) return null
      // ⚑ A capture we cannot DATE is not offered. The prompt's "Saved …" line is the whole
      // reason `capturedAt` exists, and an offer without it could only be labelled from
      // `baseUpdatedAt` — the source version's mtime — which is the exact lie the field was added
      // to remove, arriving under a malformed response where nobody would look.
      const capture = offered.capture?.capturedAt ? offered.capture : null
      const kind = offerKind(capture)
      return kind === 'none' || !capture
        ? { phase: 'clear' }
        : {
            phase: 'offer',
            capture,
            token: offered.token ?? null,
            readOnly: kind === 'readOnly',
            anchors: captureAnchors(live.current.getDocument(), collection),
          }
    } catch {
      return null
    }
  }, [collection, recoveryUrl])

  /**
   * Ask whether an earlier draft is waiting, and enter the phase the answer calls for.
   *
   * ⚑ Runs AFTER `start`, deliberately. `start` is the only path that creates or reactivates the row,
   * so asking first would race it: a brand-new session would be told "nothing stored" by a request
   * that arrived before the row existed.
   *
   * ⚑ A FAILED lookup is `unchecked`, never `clear` — see that phase. It retries itself.
   */
  const lookUpEntry = useCallback(
    async function lookUp(mine: number): Promise<void> {
      const next = await readEntry()
      if (epoch.current !== mine) return
      if (!next) {
        enterPhase({ phase: 'unchecked' })
        setStatus({ kind: 'unavailable', reason: 'unchecked' })
        clearRef(entryRetryTimer)
        entryRetryTimer.current = setTimeout(() => {
          entryRetryTimer.current = null
          if (epoch.current === mine) void lookUp(mine)
        }, ENTRY_RETRY_MS)
        return
      }
      // The lookup succeeded, so a previous `unchecked` warning no longer applies.
      setStatus((s) =>
        s.kind === 'unavailable' && s.reason === 'unchecked' ? { kind: 'idle' } : s,
      )
      enterPhase(next)
    },
    [enterPhase, readEntry],
  )

  const start = useCallback(() => {
    if (session.current.started) return
    session.current.started = true
    const mine = epoch.current
    setStatus({ kind: 'starting' })
    void (async () => {
      try {
        if (!(await requestStart(mine))) {
          if (epoch.current === mine) enterPhase({ phase: 'clear' })
          return
        }
      } catch {
        // Same guard: a failed start from an abandoned session must not mark the CURRENT one
        // unavailable, which would tell the user their live session has no backup when it does.
        if (epoch.current !== mine) return
        enterPhase({ phase: 'clear' })
        setStatus({ kind: 'unavailable', reason: 'failed' })
        return
      }
      if (epoch.current !== mine) return
      enterPhase({ phase: 'resolving' })
      await lookUpEntry(mine)
    })()
  }, [enterPhase, requestStart, lookUpEntry])

  const prepareForSave = useCallback(async (): Promise<SavePlan> => {
    clearTimer()
    // ⚑ An unresolved earlier draft is never retired by a save: send no token, so save-as-new
    // leaves the row alone and the draft is still offered next time (audit 2026-10-17).
    if (entryUnresolved()) return { proceed: true, token: null }
    // Drain anything already running BEFORE capturing, or the two would share an `expectedRevision`.
    //
    // ⚑ And ACT on what it returned rather than discarding it. If that write committed but its
    // response was lost, the token this client holds is already stale — capturing again with it
    // produces a 409, and the save is BLOCKED by the very failure the tokenless fallback exists to
    // absorb. Its verdict decides the save, exactly as a fresh capture's would.
    if (inFlight.current) {
      const prior = await inFlight.current.catch((): CaptureOutcome => ({ kind: 'indeterminate' }))
      if (prior.kind === 'conflict' || prior.kind === 'indeterminate') {
        setStatus(statusForOutcome(prior))
        return planSave(prior, session.current.token)
      }
    }
    if (!session.current.token) return { proceed: true, token: null }
    if (!live.current.modified) return { proceed: true, token: session.current.token }

    const outcome = await capture()
    const plan = planSave(outcome, session.current.token)
    setStatus(statusForOutcome(outcome))
    return plan
  }, [capture, clearTimer, entryUnresolved])

  /**
   * "Save as draft": drain, capture if the screen is ahead of the server, and report whether the
   * work on screen is now stored.
   *
   * ⚑ The verdict is `isSafe()`, not the capture's outcome. They differ when the teacher types while
   * the flush is in flight: the capture succeeds, but of the content before that keystroke, and the
   * editor is about to clear the screen. `isSafe` compares the confirmed snapshot with what is on
   * screen NOW, which is the question the caller is about to act on — the same reason the pre-expiry
   * flush asks it.
   *
   * Unlike `prepareForSave`, a transport failure is NOT tolerated here. Save proceeds without the
   * backup because the version it writes is the durable copy; a draft has no other copy, so
   * an unconfirmed capture means the editor must stay open.
   */
  const keepForLater = useCallback(async (): Promise<KeepResult> => {
    if (entryPhase.current === 'unchecked') return { kind: 'notKept', reason: 'unavailable' }
    if (entryUnresolved()) return { kind: 'notKept', reason: 'failed' }
    clearTimer()
    if (inFlight.current) await inFlight.current.catch(() => undefined)
    if (!session.current.token) return { kind: 'notKept', reason: 'unavailable' }
    if (!isSafe()) {
      setStatus({ kind: 'saving' })
      const outcome = await capture()
      setStatus(statusForOutcome(outcome))
      if (outcome.kind === 'conflict') return { kind: 'notKept', reason: 'conflict' }
    }
    const held = session.current.token
    if (!held || !isSafe()) return { kind: 'notKept', reason: 'failed' }
    return { kind: 'kept', token: held }
  }, [capture, clearTimer, isSafe, entryUnresolved])

  /**
   * "Discard changes": drain, then retire the row with the CURRENT token.
   *
   * ⚑ Drained first because opening the confirmation blurs the window, and blur flushes a capture —
   * so by the time the teacher says yes, a capture may be in flight. Retiring with the token from
   * before it would 409 against our own write and leave the draft behind.
   *
   * ⚑ The token is dropped BEFORE the request: a debounce tick or blur flush
   * between the DELETE and leaving edit mode would otherwise write the reverted screen back into a
   * row we are retiring. Leaving edit mode then ends the session (`endSession`).
   */
  const discardDraft = useCallback(async (): Promise<boolean> => {
    // ⚑ An earlier draft the teacher has not seen is not ours to delete — and while the lookup has
    // failed we cannot know one is not there. Report that a draft may remain.
    if (entryUnresolved()) return false
    clearTimer()
    if (inFlight.current) await inFlight.current.catch(() => undefined)
    const held = session.current.token
    session.current.token = null
    setReady(false)
    // No token: either no session began (nothing of this session's is stored), or `start` failed —
    // in which case an earlier draft may exist that we cannot fence, so do not claim it is gone.
    if (!held) return !session.current.started
    try {
      const res = await withDeadline(CAPTURE_TIMEOUT_MS, (signal) =>
        fetch(recoveryUrl(), {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ generation: held.generation, expectedRevision: held.revision }),
          signal,
        }),
      )
      return res.ok
    } catch {
      return false
    }
  }, [clearTimer, recoveryUrl, entryUnresolved])

  const adoptToken = useCallback((next: RecoveryToken | null | undefined) => {
    if (next) session.current.token = next
  }, [])

  const keepOffer = useCallback(() => enterPhase({ phase: 'clear' }), [enterPhase])

  /**
   * Discard: retire the offered capture server-side, then begin editing. Resolves true when the
   * server confirmed the discard; false when the draft may remain (refused, failed, or no token).
   *
   * ⚑ On failure the offer STAYS OPEN (#1056). It used to unlock whatever happened, so a refused
   * DELETE (409, 429, network) or one never sent (no session token yet) closed the dialog as if the
   * draft were gone while Manage → Your drafts still listed it. The caller shows why and lets the
   * teacher try again. The offer phase also keeps captures off the row while the DELETE is in flight.
   *
   * ⚑ Retires with the OFFER's own token — the one the GET returned with the content on screen, as
   * Manage's discard uses its row's token. The session token came from `start`, BEFORE that GET, so a
   * capture from another tab between the two left it one revision behind and the DELETE 409'd.
   *
   * ⚑ After any unconfirmed discard the offer is RECONCILED with the server, by the same two steps a
   * session begins with. `start` resumes a live row, or reactivates one a DELETE did retire before
   * its answer was lost — without it, restoring the draft would resume editing on a retired row and
   * every backup would 409. The GET then shows the draft as it is NOW, with its current token: a
   * draft another tab changed is shown again for review, and the next try sends the right revision
   * instead of the stale one forever. If the draft turns out to be gone, the discard happened.
   */
  const discardOffer = useCallback(async (): Promise<boolean> => {
    if (entry.phase !== 'offer') return false
    const held = entry.token ?? session.current.token
    const mine = epoch.current
    let retired = false
    if (held) {
      try {
        const res = await withDeadline(CAPTURE_TIMEOUT_MS, (signal) =>
          fetch(recoveryUrl(), {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ generation: held.generation, expectedRevision: held.revision }),
            signal,
          }),
        )
        retired = res.ok
      } catch {
        // Unknown whether it committed; reconciled below.
      }
    }
    if (epoch.current !== mine) return false
    if (!retired) {
      try {
        if (!(await requestStart(mine))) return false
        const next = await readEntry()
        if (epoch.current !== mine || !next) return false
        enterPhase(next)
        return next.phase === 'clear'
      } catch {
        return false
      }
    }
    // ⚑ The token is dropped BEFORE the restart. Until it finishes the row is retired and this token
    // cannot capture against it — a debounce tick in that window would fire a request guaranteed to
    // 409 and paint "backup is out of date" over a session that is merely mid-restart.
    session.current.token = null
    setReady(false)
    enterPhase({ phase: 'clear' })
    // ⚑ RESTART. A discard RETIRES the row (`retired_at`), and `capture` requires
    // `retired_at IS NULL`, so without this every capture for the rest of the editing session 409s
    // and the teacher's work stops being backed up the moment they decline yesterday's. `start` is
    // the only operation that reactivates the row.
    try {
      await requestStart(mine)
    } catch {
      // The restart failed: the session has no usable token, and the indicator says so.
      if (epoch.current === mine && !session.current.token) {
        setStatus({ kind: 'unavailable', reason: 'failed' })
      }
    }
    return true
  }, [entry, enterPhase, readEntry, requestStart, recoveryUrl])

  // Debounced capture, restarted by every edit.
  //
  // ⚑ `changeSignal` is what makes this a real debounce: its identity changes on each keystroke, so
  // the effect re-runs, clears the pending timer and schedules a fresh one — and, after a capture
  // lands, schedules the NEXT one. `ready` is here so a session that started while the user was
  // already typing still gets its first capture scheduled.
  //
  // ⚑ `entry.phase` is here for the same reason as `ready`. A tick that lands while the entry is
  // unresolved is refused by the gate and spent, so when the phase settles to `clear` — a retried
  // lookup, a slow first one outlasting the debounce, or a kept offer — nothing else here changes and
  // work typed in that window waited for another keystroke or a blur (Codex review of v1.00). The
  // gate itself stays in `captureAndReport`; this only makes sure a tick arrives after it opens.
  useEffect(() => {
    if (!active || !modified || !ready) {
      clearTimer()
      return
    }
    timer.current = setTimeout(() => void captureAndReport(), CAPTURE_DEBOUNCE_MS)
    return clearTimer
  }, [active, modified, ready, changeSignal, entry.phase, captureAndReport, clearTimer])

  // Flush on blur and when the tab is hidden — the last chance before a backgrounded tab's timers are
  // throttled, which is also the path a closing laptop lid takes.
  useEffect(() => {
    if (!active) return
    // No guard here: `captureAndReport` already tests token/active/modified unconditionally, and a
    // second weaker copy of that predicate can only drift from it.
    const flush = () => void captureAndReport()
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('blur', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('blur', flush)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [active, captureAndReport])

  // The pre-expiry flush, via the registry `IdleLogout` provides.
  useEffect(() => {
    if (!active) return
    return registerFlush({
      // ⚑ No `isSafe()` check here: `captureAndReport` applies it unconditionally, so this would be
      // the "second weaker copy of that predicate" the debounce effect below warns against — and the
      // one that drifts. It moved down there when the blur and visibilitychange flushes turned out to
      // need the same guard and had never had it.
      flush: async () => {
        clearTimer()
        await captureAndReport()
      },
      isSafe,
    })
  }, [active, registerFlush, captureAndReport, clearTimer, isSafe])

  /**
   * End the session: stop BOTH timers, invalidate anything in flight, drop all session state.
   *
   * ⚑ One function because there are three ways a session ends — leaving edit mode, switching
   * version, and unmounting — and they were drifting apart. The version-change path had been
   * resetting state without stopping the timers, which left a scheduled 429 RETRY alive: it would
   * fire later holding the old document and the old token, against the row the NEXT editor is now
   * resuming, and advance the revision under it. The next capture from the editor the user is
   * actually looking at then 409s, caused by one that no longer exists.
   */
  const endSession = useCallback(() => {
    clearAllTimers()
    // Bumping the epoch is what makes this a real teardown: any request still in flight will now
    // discard its own result instead of installing it over whatever comes next.
    epoch.current += 1
    inFlight.current = null
    session.current = { token: null, started: false, oversized: null, retryNotBefore: 0 }
    // ⚑ `ready` and the entry phase are part of the session, so they end WITH it. As three lines
    // repeated at each call site they were the same "remember to set both" hazard `enterPhase`
    // exists to remove one level down: the unmount path already omitted two of them, and a session
    // left marked ready with no token has nothing to catch it.
    capturedSignal.current = null
    setReady(false)
    enterPhase({ phase: 'idle' })
  }, [clearAllTimers, enterPhase])

  // Leaving edit mode.
  useEffect(() => {
    if (active) return
    endSession()
  }, [active, endSession])

  // A different version is a different session, even without leaving edit mode.
  useEffect(() => {
    endSession()
  }, [collection, versionId, endSession])

  // ⚑ UNMOUNT, which neither effect above covers: both are no-ops while `active` stays true and the
  // version does not change, so closing the editor mid-backoff previously left the retry scheduled.
  // A cleanup with stable deps runs only on unmount, which is exactly the moment meant.
  useEffect(() => () => endSession(), [endSession])

  // ⚑ `off` is DERIVED, not stored. Setting it from the effect above would be a setState-in-effect
  // cascade (and the lint rejects it), and it would also be a second source of truth for something
  // `active` already decides: while the form is locked there is nothing to report, whatever the last
  // capture did.
  return {
    status: active ? status : { kind: 'off' },
    entry: active ? entry : { phase: 'idle' },
    start,
    prepareForSave,
    keepForLater,
    discardDraft,
    adoptToken,
    keepOffer,
    discardOffer,
  }
}
