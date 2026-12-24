'use client'

/**
 * IdleLogout — a reliable wall-clock backstop for admin session expiry.
 *
 * Payload's built-in auto-logout is a single `setTimeout` scheduled for the token deadline;
 * browsers throttle/suspend timers in backgrounded or slept tabs, so an idle session can
 * linger on screen well past `tokenExpiration` (the server still rejects it on the next
 * request, but the tab doesn't proactively clear itself). This provider adds a dependable
 * check that does NOT rely on a single timer:
 *   - a short interval (so a focused-but-idle tab logs out within ~30s of the deadline),
 *   - plus `focus` / `visibilitychange` (so returning to a backgrounded/slept tab logs out
 *     immediately if the deadline already passed).
 *
 * It uses Payload's own auth context: `tokenExpirationMs` is the live deadline (Payload moves
 * it forward whenever the token is refreshed — e.g. the user clicks "Stay logged in" or stays
 * active), and `logOut()` performs the real server logout. So this never logs out an active
 * user; it only enforces the deadline a stale tab would otherwise ignore.
 *
 * ⚑ `logOut()` DOES NOT NAVIGATE. Verified in installed @payloadcms/ui 3.85.1
 * (`providers/Auth/index.js`): it POSTs `/<collection>/logout` and clears the in-memory user, nothing
 * more. The `router.replace()` belongs to `redirectToInactivityRoute()`, which only Payload's OWN
 * `forceLogOutTimeout` calls. This docstring used to claim "logout + redirect", and that one false
 * half sent a reviewer hunting the work-destroying path here, where it is not.
 *
 * So this component USED TO leave a ZOMBIE EDITOR: work on screen, session dead, every save 401ing —
 * and on the shared school machines this deployment targets (SPEC §13), the next person at the keyboard
 * saw the previous teacher's content. Payload's own timeout is the separate path that unmounts and
 * destroys unsaved work. Both were open gaps against the SPEC §5 durability invariant; the two
 * mechanisms are analysed in `docs/DESIGN-working-drafts.md` §1 — kept there rather than restated here,
 * so the two cannot drift apart.
 *
 * ⚑ **This component now CLEARS THE SCREEN at the deadline, but only when the work is provably safe.**
 * That conditional is the whole design, not caution: clearing an editor whose capture never landed
 * would make this component the thing that destroys unsaved work, which is precisely the failure the
 * recovery feature exists to prevent. When anything is unproven — a refused capture, an edit the
 * debounce could not reach, no provider at all — the old zombie editor is deliberately preserved: the
 * session is dead either way, and leaving the work legible on screen is the lesser harm, because the
 * teacher can still select and copy it.
 *
 * ⚑ Safety is ASKED at the deadline (`allSafe`), never remembered from the last flush. A cached
 * verdict is stale the moment the teacher types again, and the gap between the final in-window flush
 * and the deadline is up to a full poll interval — comfortably longer than it takes to type a
 * sentence, and longer than the 8-second capture debounce needs to be unable to finish.
 *
 * ⚑ **The deadline is ASKED FOR AGAIN before it is enforced (issue 1088).** Classroom Navigator
 * shares this sign-in cookie and renews it from its own server (docs/CLASSROOM-MANAGER-API.md §4.4).
 * Payload's deadline in this tab cannot see that, and logging out at the old one would end the
 * renewed sign-in in BOTH apps. So inside the flush window, and again at the deadline, this asks
 * Payload's own `GET /api/users/me` for the cookie's real expiry. A later one is handed to Payload
 * (`setUser`), which moves its own reminder and logout timers too, and this effect re-runs with it.
 * A tab that wakes after its deadline may still have Payload's own timer post a logout before any
 * of this runs; `./expiryLogoutGuard.ts` holds that request back while the cookie ends later.
 * An explicit Log out is never held back.
 * If the answer does not come, the deadline stands: never staying signed in by mistake.
 *
 * Mounted via admin.components.providers, so it's always present and (per Payload's provider
 * tree) rendered inside AuthProvider. It renders its children unchanged.
 *
 * ⚑ **It also HOSTS the edit-recovery flush registry**, and that is deliberate rather than incidental.
 * The pre-expiry flush (design §5) needs code that lives in the editor — the live capture token, the
 * in-flight write, the current form snapshot — but the deadline is known only here. Making this
 * component the provider means ONE component owns the deadline and the thing to do before it.
 *
 * ⚑ The reason is not that provider order is ambiguous — it is fully determined (`providers[0]` is
 * outermost). It is that getting it wrong fails SILENTLY: a mis-ordered array leaves this component
 * consuming the registry's no-op default, the pre-expiry flush never runs, and nothing reports it.
 * The editor registers on mount and unregisters on unmount; see `EditRecovery/flushRegistry`.
 */
import React, { useEffect, useRef } from 'react'
import { useAuth, useConfig } from '@payloadcms/ui'

import { EditRecoveryFlushProvider, useFlushRegistry } from '../EditRecovery/flushRegistry'
import { installExpiryLogoutGuard, sessionEndingAfter } from './expiryLogoutGuard'

/** Exported so the spec asserts against the REAL cadence rather than a copy that can drift from it. */
export const CHECK_INTERVAL_MS = 30_000

/**
 * How far ahead of the deadline to flush unsaved work.
 *
 * ⚑ **DERIVED from {@link CHECK_INTERVAL_MS} rather than merely documented as larger than it.** This
 * fires from that same interval, so a lead shorter than the polling period can fall entirely between
 * two ticks and never run — and the symptom is silence: no type error, no failing test, the headline
 * §5 guarantee just quietly becomes a no-op. Someone raising the poll interval for battery reasons
 * has no reason to connect it to edit recovery, so the relationship is enforced here instead of
 * trusted. It also has to leave the capture time to finish while the token is still VALID: a flush
 * that starts at the deadline is a flush that 401s.
 */
export const FLUSH_LEAD_MS = Math.max(90_000, CHECK_INTERVAL_MS * 3)

export default function IdleLogout({ children }: { children?: React.ReactNode }) {
  const { user, tokenExpirationMs, logOut, setUser } = useAuth()
  /**
   * Payload's own post-inactivity destination, DERIVED rather than restated.
   *
   * `admin.routes.inactivity` defaults to `/logout-inactivity` and `routes.admin` to `/admin`; a
   * hardcoded `/admin/logout-inactivity` pins BOTH, and this component sits inside `ConfigProvider`
   * (that is also why `useAuth` works here), so there is nothing stopping it asking. It is a real
   * view, so the redirect lands somewhere that explains itself rather than on a bare login form.
   */
  const { config } = useConfig()
  const adminRoute = config.routes.admin
  const inactivityRoute = `${adminRoute}${config.admin.routes.inactivity}`
  /** Payload's own "who am I" for the signed-in collection: it answers the cookie's `exp`. */
  const meUrl = `${config.routes.api}/${config.admin.user}/me`
  const logoutPath = `${config.routes.api}/${config.admin.user}/logout`
  /** Payload's own Log out page: a logout sent from it is a person's, never held back. */
  const logoutPage = `${adminRoute}${config.admin.routes.logout}`
  /**
   * The last deadline this tab knew. Kept when Payload clears its session: Payload clears it BEFORE
   * it sends the logout (`authSessionRequests.logOut`), and the guard needs it at that moment.
   */
  const lastDeadline = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (typeof tokenExpirationMs === 'number') lastDeadline.current = tokenExpirationMs
  }, [tokenExpirationMs])

  // ⚑ Every expiry logout from this tab, Payload's own timer included, goes through this guard
  // (./expiryLogoutGuard.ts). Installed once, for as long as the admin is open, signed in or not.
  useEffect(
    () =>
      installExpiryLogoutGuard({
        logoutPath,
        logoutPage,
        meUrl,
        deadline: () => lastDeadline.current,
      }),
    [logoutPath, logoutPage, meUrl],
  )
  // Owned here, not consumed from a parent — so no inner component is needed just to read what this
  // one provides.
  const registry = useFlushRegistry()
  const { runAll, allSafe } = registry

  useEffect(() => {
    if (!user || !tokenExpirationMs) return

    let loggingOut = false
    let cancelled = false
    let asking: Promise<boolean> | null = null

    /**
     * True when the shared cookie now ends later than `tokenExpirationMs` (Classroom Navigator
     * renewed it); Payload is then given the later deadline. False on any failure, so the deadline
     * stands.
     */
    const askServer = async (atDeadline: boolean): Promise<boolean> => {
      const session = await sessionEndingAfter(fetch, meUrl, tokenExpirationMs)
      if (!session) return false
      // A slow poll must never replace the fresh deadline check's answer.
      if (!cancelled && atDeadline === loggingOut) {
        setUser(session as Parameters<typeof setUser>[0])
      }
      return true
    }
    /** Only pre-expiry polls can join a request already in flight. */
    const renewedElsewhere = (): Promise<boolean> =>
      (asking ??= askServer(false).finally(() => {
        asking = null
      }))

    const expire = () => {
      // ⚑ The flush is NOT retried here. The token is already dead, so a capture would 401; the
      // work that survives is whatever the in-window flushes below already stored. Firing one
      // last request alongside `logOut` would only race the logout and fail.
      //
      // ⚑ ASKED NOW, not remembered from the last flush. A remembered verdict is stale by
      // construction: a flush that succeeded 29 seconds ago says nothing about text typed two
      // seconds ago, and the 8-second capture debounce cannot land in that gap — so a cached
      // boolean would clear the screen over work that was never stored. `allSafe` is synchronous
      // and each editor answers for the content on screen at this instant.
      const clearScreen = allSafe()
      // ⚑ …and INVALIDATED by any input while `logOut()` is pending. Payload clears its user the
      // moment logout starts, so recovery goes inactive and unregisters — asking `allSafe()` again
      // afterwards would see an empty registry and say true — yet the textarea still accepts
      // typing until the request settles. Text typed in that gap was never captured, so the
      // unsafe-work policy applies to it: keep the screen (audit F-C63-003). `input` fires for
      // typing, paste, drop and cut alike; capture phase, so no field can stop it reaching us.
      let typedSinceVerdict = false
      const onInput = () => {
        typedSinceVerdict = true
      }
      document.addEventListener('input', onInput, true)
      // ⚑ Runs on REJECTION as well as success. `logOut()` can fail — the network is exactly what
      // an expiring session tends to have trouble with — and a bare `.then()` would leave an
      // unhandled rejection AND skip the clear entirely, with `loggingOut` already latched so no
      // later tick retries. The previous teacher's document would sit on the shared screen because
      // a request failed. The session is dead either way, and the inactivity route re-establishes
      // the logged-out state.
      const clearIfSafe = () => {
        // ⚑ A HARD navigation, not `router.replace`. The point is that nothing of the previous
        // teacher's document survives on a shared machine, and a soft transition keeps the whole
        // React tree — including the form state we are trying to remove — alive in memory. This is
        // also why it runs after `logOut()` resolves: navigating first would abandon the logout
        // request and leave a live session cookie behind.
        document.removeEventListener('input', onInput, true)
        if (clearScreen && !typedSinceVerdict) {
          // ⚑ `?redirect=` only for a path INSIDE the admin, matching Payload's own
          // `redirectToInactivityRoute`. Appending it unconditionally — as this did while the route
          // was hardcoded — hands the login form a return path it may have no business honouring.
          const path = window.location.pathname
          const back = path.startsWith(adminRoute) ? `?redirect=${encodeURIComponent(path)}` : ''
          window.location.replace(`${inactivityRoute}${back}`)
        }
      }
      void logOut().then(clearIfSafe, clearIfSafe)
    }

    const check = () => {
      if (loggingOut) return
      const now = Date.now()

      if (now >= tokenExpirationMs) {
        loggingOut = true
        // ⚑ Asked fresh at the deadline: Classroom Navigator may have renewed since the last
        // answer.
        void askServer(true).then((renewed) => {
          // `cancelled`: the deadline moved (or the user changed) while we asked.
          if (!renewed && !cancelled) expire()
        })
        return
      }

      // ⚑ Runs on EVERY tick inside the window, not once. Two defects in the one-shot version:
      // an editor that registers AFTER the window opens found the single attempt already spent on
      // an empty registry, and anything typed after that attempt had no final flush at all — the
      // guarantee held only for work that happened to exist at one instant 90 seconds out. Repeating
      // is cheap: a flush with nothing dirty to send is a no-op inside the editor's own guard.
      //
      // Its RESULT is deliberately not stored: `allSafe()` above is the authority, and a second,
      // ageing copy of the same question is exactly what made the earlier version wrong.
      if (now >= tokenExpirationMs - FLUSH_LEAD_MS) {
        // On every tick of the window, so Payload's own reminder (a minute before) and logout timer
        // see a renewal that happened while this tab was idle.
        void renewedElsewhere()
        void runAll()
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') check()
    }

    const interval = setInterval(check, CHECK_INTERVAL_MS)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', onVisibility)
    check() // immediate: catches returning to a tab that was idle past the deadline

    return () => {
      cancelled = true
      clearInterval(interval)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [
    user,
    tokenExpirationMs,
    logOut,
    setUser,
    meUrl,
    runAll,
    allSafe,
    adminRoute,
    inactivityRoute,
  ])

  return <EditRecoveryFlushProvider registry={registry}>{children}</EditRecoveryFlushProvider>
}
