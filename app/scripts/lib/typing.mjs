/**
 * Per-keystroke timing for one text box, shared by `bench-typing.mjs` (the version edit page) and
 * `bench-pages.mjs` (the heavy pages' boxes). Plan: docs/archive/PLAN-editing-typing-speed-2026-10-23.md §3.2.
 *
 * Types `text` into the box once per CPU throttle rate with real key events, and reads each key's
 * latency from the Event Timing API (`keydown` duration, which runs until the next paint). Event
 * Timing only reports events of 16 ms or more, so a key with no entry was faster than that, but only
 * if it arrived: each pass counts the keydowns the box received and checks the typed text appears
 * exactly at the caret. If either check fails the pass gets an `error` and no percentiles, and the
 * remaining rates are skipped. Otherwise the percentiles are over ALL typed keys, with unreported
 * keys counted as below the threshold; a percentile that lands on one prints as "<16", never 0.
 * `maxMs` is null when no key was reported. After each pass the typed text is deleted again with
 * Backspace (unthrottled, unmeasured), so every rate types the same keys into the same box and page
 * state (for example a search box filtering the full list); it throws if the box is not back as it was.
 *
 * The caller opens the page, puts the caret in the box (click it, then press End) and lets the page
 * settle first.
 *
 * Also holds the two scripts' other shared page steps: `skipWelcome` and `combinePair`.
 */
import fs from 'node:fs'
import path from 'node:path'

export const LESSONS_SEARCH = {
  label: 'Lessons: search',
  path: '/',
  selector: 'input[aria-label="Search lesson plans"]',
  text: 'cell structure',
}

/**
 * Closes what a new account sees after signing in (issue 964), so a run needs no accounts prepared in
 * the database first. Both dialogs cover the boxes typed into later:
 *
 *   - an administrator's setup checklist, closed with "Remind me next time", which puts it off for the
 *     rest of this sign-in;
 *   - the welcome tour, which shows after the checklist (or at once when none is due), closed with
 *     "Skip tour", which saves it as seen on the account.
 *
 * Call it once after signing in, on the page signing in landed on. It waits up to `timeoutMs` for
 * either to be drawn (that happens as the page hydrates).
 *
 * @returns {Promise<{ tour: boolean, checklist: boolean }>} which of the two it closed.
 */
export async function skipWelcome(page, { timeoutMs = 5_000 } = {}) {
  const skip = page.getByRole('button', { name: 'Skip tour' })
  const remind = page.getByRole('button', { name: 'Remind me next time' })
  const closed = { tour: false, checklist: false }
  try {
    await skip.or(remind).first().waitFor({ state: 'visible', timeout: timeoutMs })
  } catch {
    return closed
  }
  if (await remind.isVisible()) {
    await remind.click()
    await remind.waitFor({ state: 'hidden', timeout: 10_000 })
    closed.checklist = true
  }
  // The tour replaces the checklist in the same render, so it is already drawn when it is due.
  if (await skip.isVisible()) {
    await skip.click()
    await skip.waitFor({ state: 'hidden', timeout: 10_000 })
    closed.tour = true
  }
  return closed
}

/**
 * The two versions a Combine review compares, as `bench-typing.mjs` reports them (issue 964): the one
 * typed into (where the review started, read from the page) and the other one of the pair it was
 * asked for. The review may start from either version, so `typedIn` can be `combineWith`.
 */
export function combinePair(typedIn, version, combineWith) {
  return { version: typedIn, combineWith: typedIn === combineWith ? version : combineWith }
}

// `sorted` holds one entry per typed key; BELOW marks a key with no Event Timing entry.
const BELOW = -1
const quantile = (sorted, p) => {
  const v = sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
  return v === BELOW ? '<16' : Math.round(v)
}

/**
 * @returns {Promise<{ delivered: boolean, passes: Record<string, object> }>} one pass per rate,
 *   keyed `cpu1x`, `cpu4x` …; `delivered` is false when a pass's keys did not arrive as typed.
 */
export async function measureTyping(
  page,
  selector,
  { text, rates, keyDelayMs = 120, settleMs = 8_000, profileDir = undefined, label = 'bench' },
) {
  const cdp = await page.context().newCDPSession(page)
  const passes = {}
  let delivered = true
  try {
    for (const rate of rates) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate })
      await page.waitForTimeout(settleMs)
      await page.evaluate((id) => {
        const box = document.querySelector(id)
        window.__bench = {
          keys: [],
          longTasks: [],
          observers: [],
          received: 0,
          before: box.value,
          // `End` moves to the end of the caret's LINE in a multi-line textarea, so the keys land at
          // the caret, not necessarily at the end of the text.
          caret: box.selectionStart,
          onKey: () => window.__bench.received++,
        }
        box.addEventListener('keydown', window.__bench.onKey)
        const keys = new PerformanceObserver((list) => {
          for (const e of list.getEntries())
            if (e.name === 'keydown') window.__bench.keys.push(e.duration)
        })
        keys.observe({ type: 'event', durationThreshold: 16 })
        const tasks = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) window.__bench.longTasks.push(e.duration)
        })
        tasks.observe({ type: 'longtask' })
        window.__bench.observers.push(keys, tasks)
      }, selector)
      const profiling = profileDir && rate === 1
      if (profiling) {
        await cdp.send('Profiler.enable')
        await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
        await cdp.send('Profiler.start')
      }
      const started = Date.now()
      await page.keyboard.type(text, { delay: keyDelayMs })
      const typingWallMs = Date.now() - started
      await page.waitForTimeout(4_000)
      if (profiling) {
        const { profile } = await cdp.send('Profiler.stop')
        fs.mkdirSync(profileDir, { recursive: true })
        fs.writeFileSync(path.join(profileDir, `${label}.cpuprofile`), JSON.stringify(profile))
      }
      const { keys, longTasks, received, before, caret, after } = await page.evaluate((id) => {
        const box = document.querySelector(id)
        box.removeEventListener('keydown', window.__bench.onKey)
        window.__bench.observers.forEach((o) => o.disconnect())
        const { keys, longTasks, received, before, caret } = window.__bench
        return { keys, longTasks, received, before, caret, after: box.value }
      }, selector)
      const pass = {
        keysTyped: text.length,
        keysReceived: received,
        keysReported: keys.length,
        keysBelowThreshold: text.length - keys.length,
      }
      if (
        received !== text.length ||
        after !== before.slice(0, caret) + text + before.slice(caret) ||
        keys.length > text.length
      ) {
        passes[`cpu${rate}x`] = {
          ...pass,
          error: 'input not delivered as typed',
          // What arrived at the caret, against what was typed there.
          atCaret: after.slice(Math.max(0, caret - 20), caret + text.length + 20),
          expected:
            before.slice(Math.max(0, caret - 20), caret) + text + before.slice(caret, caret + 20),
          lengthDelta: after.length - before.length,
        }
        delivered = false
        break
      }
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      for (let i = 0; i < text.length; i++) await page.keyboard.press('Backspace')
      const reset = await page.evaluate((id) => document.querySelector(id).value, selector)
      if (reset !== before)
        throw new Error(`the box did not go back to its text before the ${rate}× pass`)
      const sorted = [...keys, ...Array(text.length - keys.length).fill(BELOW)].sort(
        (a, b) => a - b,
      )
      passes[`cpu${rate}x`] = {
        ...pass,
        medianMs: quantile(sorted, 0.5),
        p90Ms: quantile(sorted, 0.9),
        p95Ms: quantile(sorted, 0.95),
        maxMs: keys.length ? Math.round(Math.max(...keys)) : null,
        longTaskTotalMs: Math.round(longTasks.reduce((a, b) => a + b, 0)),
        typingWallMs,
      }
    }
  } finally {
    // Leave the page unthrottled for whatever the caller does next.
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {})
    await cdp.detach().catch(() => {})
  }
  return { delivered, passes }
}
