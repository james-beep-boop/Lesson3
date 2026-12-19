/**
 * Typing benchmark for the version edit page: headless Chromium, real key events.
 * (docs/PLAN-editing-typing-speed-2026-10-23.md §3.2, §3.4 and §6.)
 *
 * Measures what a person feels while typing into a prose field: per-keystroke latency from the Event
 * Timing API (`keydown` duration, which runs until the next paint), total long-task time, and
 * optionally a CPU profile. Run it against a PRODUCTION build; dev mode is several times slower and
 * says nothing about the deployed app.
 *
 * ⚑ THROWAWAY STACKS ONLY. It signs in with the local seed Site Administrator and types into a real
 * version. Nothing is saved as a version, but edit recovery keeps a private draft for that account,
 * and the next run then opens on the restore prompt and stops ("restore prompt is open"). Clear
 * drafts between runs (`DELETE FROM edit_recovery` on the throwaway database). It refuses any host
 * but localhost unless BENCH_ALLOW_HOST names it.
 *
 * Run it from the `lesson3-e2e` image (Playwright + Chromium), sharing the app container's network so
 * that `localhost:3000` is the app, from the repo root:
 *
 *   docker run --rm --network container:<app-container> \
 *     -v "$PWD/app/scripts:/app/scripts:ro" -w /app lesson3-e2e node scripts/bench-typing.mjs
 *
 * Environment (all optional):
 *   BENCH_URL       app origin                                   default http://localhost:3000
 *   BENCH_VERSION   lesson-bundle-versions id to open            default 2
 *   BENCH_LESSON    0-based lesson row to type into              default 5
 *   BENCH_EMAIL / BENCH_PASSWORD                                 default the local seed Site Administrator
 *   BENCH_RATES     CPU throttle rates, comma-separated          default 1,4
 *   BENCH_PROFILE   directory for <label>.cpuprofile (1× pass)   default none
 *   BENCH_LABEL     name printed with the result                 default "bench"
 *   BENCH_COMBINE_WITH  another version of the same plan: type with a Combine review open
 *                   (issue 964). Opens BENCH_VERSION with `?combineWith=<id>`, presses "Continue in
 *                   editor" (twice when the combination has to start from the other version, which
 *                   then becomes the version typed into), and types once the review is on screen.
 *                   The result's `version` is the one typed into and `combine.with` the other one,
 *                   with how many fields need a choice; pick a pair that has some. default none
 *
 * Signing in skips the welcome tour (saved as seen for that account) and puts off the setup checklist
 * for this sign-in, if they show.
 *
 * Prints one JSON line. Latencies are in ms. Event Timing only reports events of 16 ms or more, so a
 * key with no timing entry was faster than that, but only if it actually arrived (plan §4.5). Each pass
 * therefore counts the keydowns the textarea received and checks the typed text appears exactly at
 * the caret; if either check fails it prints the pass and exits 1 with no percentiles. The
 * measurement itself is `lib/typing.mjs`, shared with `bench-pages.mjs`.
 */
import { chromium } from '@playwright/test'

import { combinePair, measureTyping, skipWelcome } from './lib/typing.mjs'

const BASE = process.env.BENCH_URL ?? 'http://localhost:3000'
const VERSION = process.env.BENCH_VERSION ?? '2'
const LESSON = Number(process.env.BENCH_LESSON ?? '5')
const EMAIL = process.env.BENCH_EMAIL ?? 'siteadmin@local.test'
const PASSWORD = process.env.BENCH_PASSWORD ?? 'local1234'
const RATES = (process.env.BENCH_RATES ?? '1,4').split(',').map(Number)
const PROFILE_DIR = process.env.BENCH_PROFILE
const LABEL = process.env.BENCH_LABEL ?? 'bench'
const COMBINE_WITH = process.env.BENCH_COMBINE_WITH
const TEXT = 'the heart pumps blood around the body'
const KEY_DELAY_MS = 120

const host = new URL(BASE).hostname
if (!['localhost', '127.0.0.1', process.env.BENCH_ALLOW_HOST].includes(host)) {
  console.error(`bench-typing: refusing to run against ${host}; set BENCH_ALLOW_HOST to allow it.`)
  process.exit(2)
}

/**
 * Starts the Combine review the `?combineWith=` dialog offers. "Continue in editor" either starts it
 * on this version, or first moves to the version the combination must start from, where the dialog
 * opens again and needs a second press.
 */
async function openCombineReview(page) {
  const review = page.locator('section.lp-combine')
  for (let press = 0; press < 2; press++) {
    await page
      .getByRole('button', { name: 'Continue in editor' })
      .click({ timeout: 60_000 })
      .catch(() => {
        throw new Error(
          'no "Continue in editor": the two versions have nothing to combine, or are not of one plan',
        )
      })
    if (
      await review.waitFor({ timeout: 30_000 }).then(
        () => true,
        () => false,
      )
    )
      return
  }
  throw new Error('the Combine review did not open')
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(`${BASE}/login`)
  await page.fill('input[type=email]', EMAIL)
  await page.fill('input[type=password]', PASSWORD)
  await page.press('input[type=password]', 'Enter')
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 })
  await skipWelcome(page)

  const editPage = `${BASE}/admin/collections/lesson-bundle-versions/${VERSION}`
  if (COMBINE_WITH) {
    await page.goto(`${editPage}?combineWith=${COMBINE_WITH}`)
    await openCombineReview(page)
  } else {
    await page.goto(`${editPage}?edit=1`)
  }
  const fieldId = `#field-lessons__${LESSON}__overview`
  await page.waitForSelector(fieldId, { state: 'attached', timeout: 60_000 })
  // Let lazy field rendering and the first server form-state round-trip settle.
  await page.waitForTimeout(6_000)
  if (await page.$('[role=dialog], dialog')) throw new Error('restore prompt is open; clear drafts')

  // The realistic shape: every lesson collapsed, one open.
  await page.evaluate(() =>
    [...document.querySelectorAll('#field-lessons .array-field__header-action')]
      .find((b) => b.textContent.trim() === 'Collapse All')
      ?.click(),
  )
  await page.waitForTimeout(1_500)
  await page.evaluate(
    (row) => document.querySelector(`#lessons-row-${row} .collapsible__toggle`)?.click(),
    LESSON,
  )
  await page.waitForTimeout(2_000)
  const field = page.locator(fieldId)
  await field.scrollIntoViewIfNeeded()
  await field.click()
  await page.keyboard.press('End')

  const result = { label: LABEL, version: VERSION, lesson: LESSON, keys: TEXT.length }
  if (COMBINE_WITH) {
    const pair = combinePair(new URL(page.url()).pathname.split('/').pop(), VERSION, COMBINE_WITH)
    result.version = pair.version
    result.combine = {
      with: pair.combineWith,
      conflicts: await page.locator('section.lp-combine fieldset').count(),
    }
  }
  const { delivered, passes } = await measureTyping(page, fieldId, {
    text: TEXT,
    rates: RATES,
    keyDelayMs: KEY_DELAY_MS,
    profileDir: PROFILE_DIR,
    label: LABEL,
  })
  Object.assign(result, passes)
  if (!delivered) process.exitCode = 1
  console.log(JSON.stringify(result))
} finally {
  await browser.close()
}
