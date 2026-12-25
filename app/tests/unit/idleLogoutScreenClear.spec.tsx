// @vitest-environment jsdom

/**
 * `IdleLogout` — the SCREEN CLEAR at the session deadline, and the condition on it.
 *
 * ⚑ This pins a work-destroying invariant, which is why it exists rather than being left to review
 * (CLAUDE.md, working process). Clearing the screen is the right outcome on the shared school
 * machines this deployment targets (SPEC §13) — but only when the unsaved work is provably stored.
 * Get the condition backwards and this component becomes the thing that destroys the work edit
 * recovery was built to protect, and it does so silently, in an unattended tab, minutes after the
 * teacher walked away. Nothing else in the system would report it.
 *
 * The whole surface is therefore two assertions and their inverse: safe ⇒ navigate, anything
 * unproven ⇒ log out and LEAVE THE WORK ON SCREEN.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  tokenExpirationMs: 0,
  logOut: vi.fn(async () => true),
}))

vi.mock('@payloadcms/ui', () => ({
  useAuth: () => ({
    user: { id: 1, collection: 'users' },
    tokenExpirationMs: mocks.tokenExpirationMs,
    logOut: mocks.logOut,
  }),
  // Payload's own defaults, which this project does not override — the component derives the
  // inactivity URL from these rather than restating `/admin/logout-inactivity`.
  useConfig: () => ({
    config: {
      routes: { admin: '/admin', api: '/api' },
      admin: { routes: { inactivity: '/logout-inactivity' }, user: 'users' },
    },
  }),
}))

import IdleLogout, {
  CHECK_INTERVAL_MS,
  FLUSH_LEAD_MS,
} from '../../src/components/IdleLogout/index.js'
import { useEditRecoveryFlushRegistry } from '../../src/components/EditRecovery/flushRegistry.js'

let replace: ReturnType<typeof vi.fn>

/** What the flush does — it no longer RETURNS anything, so this is about how it completes. */
type Verdict = 'ok' | 'reject' | 'hang'

/**
 * An editor mounted inside the provider, registering a flush and a safety probe.
 *
 * Registered through the real `useEditRecoveryFlushRegistry`, not by reaching into the registry —
 * the hand-off between the two components is half of what this file is checking, and a test that
 * bypassed it would keep passing if the provider stopped being wired up at all.
 *
 * ⚑ `flush` and `safe` are SEPARATE inputs on purpose. The defect this file pins is precisely the
 * case where they disagree: a flush that succeeded, followed by a keystroke, so a verdict remembered
 * from that flush says "safe" while the editor itself knows better.
 */
function FakeEditor({
  flush = 'ok',
  safe,
  onFlush,
}: {
  flush?: Verdict
  /** The probe's answer. Defaults to agreeing with a flush that completed. */
  safe?: boolean | (() => boolean)
  onFlush?: () => void
}) {
  const { register } = useEditRecoveryFlushRegistry()
  React.useEffect(
    () =>
      register({
        flush: async () => {
          onFlush?.()
          if (flush === 'reject') throw new Error('flush blew up')
          if (flush === 'hang') return new Promise<void>(() => {})
        },
        isSafe: () => {
          if (typeof safe === 'function') return safe()
          if (typeof safe === 'boolean') return safe
          return flush === 'ok'
        },
      }),
    [register, flush, safe, onFlush],
  )
  return null
}

const settle = () =>
  act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })

/**
 * Mount inside the flush window, then step to the deadline one poll at a time.
 *
 * Stepped, with microtasks settled between ticks, rather than one big `advanceTimersByTime`: real
 * ticks are 30 seconds apart and a real flush takes milliseconds, and firing every intervening tick
 * back-to-back with no chance for a promise to resolve reproduces neither.
 */
async function runToDeadline(children?: React.ReactNode) {
  mocks.tokenExpirationMs = Date.now() + FLUSH_LEAD_MS - 1_000
  render(<IdleLogout>{children}</IdleLogout>)
  await settle() // the immediate on-mount check, already inside the window

  for (let elapsed = 0; elapsed <= FLUSH_LEAD_MS; elapsed += CHECK_INTERVAL_MS) {
    await act(async () => {
      vi.advanceTimersByTime(CHECK_INTERVAL_MS)
    })
    await settle()
    if (mocks.logOut.mock.calls.length > 0) break
  }
  await settle()
}

beforeEach(() => {
  mocks.logOut.mockClear()
  replace = vi.fn()
  // jsdom's `location` is not writable; redefine just the method under test.
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, pathname: '/admin/collections/lesson-bundle-versions/7', replace },
  })
  vi.useFakeTimers({ shouldAdvanceTime: true })
  // Nothing renewed the sign-in elsewhere: the server's deadline is the one this tab holds
  // (`idleLogoutRenewedElsewhere.spec.tsx` covers a renewal).
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ user: { id: 1 }, exp: Math.floor(mocks.tokenExpirationMs / 1000) }),
    ),
  )
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the screen clears only when the work is provably stored', () => {
  it('navigates away when every editor reports SAFE', async () => {
    await runToDeadline(<FakeEditor />)

    expect(mocks.logOut).toHaveBeenCalledTimes(1)
    expect(replace, 'a confirmed capture earns the screen clear').toHaveBeenCalledTimes(1)
    // The return path matters: signing back in must land on the document, not the admin root.
    expect(replace.mock.calls[0][0]).toBe(
      '/admin/logout-inactivity?redirect=%2Fadmin%2Fcollections%2Flesson-bundle-versions%2F7',
    )
  })

  /**
   * ⚑ THE ASSERTION THIS FILE EXISTS FOR, and it covers two routes to the same state. A refused
   * capture (429, 409, dropped connection) leaves the text on screen as the only copy. So does a
   * capture that SUCCEEDED followed by a keystroke two seconds before the deadline, inside the
   * 8-second debounce that cannot finish — which is why safety is asked of the editor at the deadline
   * rather than remembered from the last flush. Both arrive here as one thing: the probe says no.
   * Logging out is still correct either way; wiping the screen would delete the last copy.
   */
  it('leaves the editor on screen when an editor reports UNSAFE', async () => {
    await runToDeadline(<FakeEditor safe={false} />)

    expect(mocks.logOut, 'the session must still end').toHaveBeenCalledTimes(1)
    expect(replace, 'the last copy of the work must not be wiped').not.toHaveBeenCalled()
  })

  /**
   * ⚑ A flush that REJECTS is a different path from one that hangs, and this file's thesis — a failed
   * flush does not condemn work the editor knows is stored — was only ever proven for the hang. The
   * `reject` mode existed in the test double with nothing exercising it, which reads as if a third
   * behaviour were covered.
   */
  it('clears the screen when the probe says safe despite a flush that THREW', async () => {
    await runToDeadline(<FakeEditor flush="reject" safe={true} />)

    expect(mocks.logOut).toHaveBeenCalledTimes(1)
    expect(replace, 'a thrown flush is not evidence the work is missing').toHaveBeenCalledTimes(1)
  })

  it('treats a THROWN probe as unsafe', async () => {
    await runToDeadline(
      <FakeEditor
        safe={() => {
          throw new Error('probe blew up')
        }}
      />,
    )

    expect(replace).not.toHaveBeenCalled()
  })

  /**
   * The mirror image: a flush that FAILED, or never resolved, does not condemn work that the editor
   * knows is stored — the safety question is about content, not about the last request's fate.
   */
  it('clears the screen when the probe says safe despite a failed flush', async () => {
    await runToDeadline(<FakeEditor flush="hang" safe={true} />)

    expect(replace).toHaveBeenCalledTimes(1)
  })

  /**
   * ⚑ Two editors, one safe and one not — the whole point of `allSafe` being a conjunction. An
   * `Array.some` there would clear the screen on the strength of the editor that had nothing to lose.
   */
  it('requires EVERY editor to be safe, not just one', async () => {
    await runToDeadline(
      <>
        <FakeEditor />
        <FakeEditor safe={false} />
      </>,
    )

    expect(replace).not.toHaveBeenCalled()
  })

  /**
   * ⚑ OVERLAPPING FLUSHES. The interval, `focus` and `visibilitychange` can all reach `runAll` inside
   * the window. Concurrent runs would have each editor capturing against a token another run had just
   * advanced — self-inflicted 409s from the mechanism meant to protect the work. A run in progress is
   * joined, not duplicated.
   */
  it('does not start a second flush while one is running', async () => {
    let started = 0

    mocks.tokenExpirationMs = Date.now() + FLUSH_LEAD_MS - 1_000
    render(
      <IdleLogout>
        <FakeEditor
          flush="hang"
          safe={true}
          onFlush={() => {
            started += 1
          }}
        />
      </IdleLogout>,
    )
    await settle()

    // Three triggers, all inside the window, before anything can resolve.
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    await act(async () => {
      vi.advanceTimersByTime(CHECK_INTERVAL_MS)
    })
    await settle()

    expect(started, 'concurrent triggers must join the run in progress').toBe(1)
  })

  /**
   * No editor mounted — an admin idling on a list view. Vacuously safe: there is no unsaved work, so
   * clearing is pure benefit and the shared-machine case is the only one left.
   */
  it('clears the screen when no editor is mounted at all', async () => {
    await runToDeadline()

    expect(replace).toHaveBeenCalledTimes(1)
  })
})

/**
 * Audit F-C63-003 (2026-10-28). The verdict is taken BEFORE `logOut()` is awaited, and Payload
 * clears its user the moment logout starts — so recovery goes inactive while the request is still
 * in flight, but the textarea keeps accepting input. Text typed in that gap was never captured, and
 * the stale "safe" verdict used to clear it off the screen.
 */
describe('input while logout is pending', () => {
  it('keeps the screen when something is typed before logout settles', async () => {
    let settleLogout: () => void = () => {}
    mocks.logOut.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (settleLogout = () => resolve(true))),
    )
    await runToDeadline(<FakeEditor />)
    expect(mocks.logOut).toHaveBeenCalledTimes(1)

    const field = document.createElement('textarea')
    document.body.append(field)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await act(async () => settleLogout())
    await settle()
    field.remove()

    expect(replace, 'uncaptured text typed during logout must stay legible').not.toHaveBeenCalled()
  })

  it('still clears when nothing is typed while logout is pending', async () => {
    let settleLogout: () => void = () => {}
    mocks.logOut.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (settleLogout = () => resolve(true))),
    )
    await runToDeadline(<FakeEditor />)
    await act(async () => settleLogout())
    await settle()

    expect(replace).toHaveBeenCalledTimes(1)
  })
})
