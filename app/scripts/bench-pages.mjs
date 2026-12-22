/**
 * Page timing, SQL query counts and typing speed on the big-school data (issue 948; the data is
 * `make-big-school.ts`, docs/TESTING.md → "Big-school test data").
 *
 * 1. Pages. Signs in as each of the four user types, then opens each main page with a plain request
 *    carrying that person's session: Lessons, a lesson page with few presentations, the one with the
 *    most, Manage, Messages, Discussions, the Guide, a version edit page and the usage report. Each
 *    page is fetched once to warm up, then BENCH_RUNS times. For each it records the median time to
 *    first byte (the server's own time; these pages build everything before they send), the median
 *    time to the last byte, the status, and how many SQL queries the request ran. The query count
 *    comes from the app's own log: run the app with QUERY_COUNT=1 (`src/lib/queryCount.ts`) and point
 *    BENCH_SERVER_LOG at that log. Each request carries an `x-bench-id` header, unique to this run, so
 *    its line can be found. The version edit page is the heaviest plan that user may edit; a Teacher,
 *    who may edit none, is sent away from it, as from Manage. Each page must answer as it should for
 *    that user type (`expectedOutcome` in `lib/benchPages.mjs`).
 * 2. Panels (issue 958). Manage reads the rows of its heavy panels only when one is opened. For the
 *    Site and Subject administrator, opens each such panel as an administrator does (`MANAGE_PANELS`
 *    in `lib/benchPages.mjs`): on a fresh Manage page, presses its heading (a nested panel's parent
 *    first), and times the wait from that press until its rows are in — the request has answered, its
 *    answer has arrived and no "Loading…" line is left. One warm-up, then BENCH_RUNS runs; the median
 *    wait, the status, how many rows it showed and the SQL queries of its request. Manage itself, with
 *    every panel closed, is the Manage row of 1.
 * 3. Typing. As the Site administrator, types into the heavy pages' boxes with real key events and
 *    reports per-keystroke time at each CPU throttle rate (`lib/typing.mjs`; 4× is about a cheap
 *    Android phone): the Lessons search box, Manage's "Delete a presentation" search box, Add people,
 *    and, with BENCH_ZIP, the Upload ARES files password box after checking that ZIP. Nothing is
 *    imported, saved or sent; the checked ZIP stays on the server until it is cleared as usual.
 *
 * Writes one JSON file (BENCH_OUT) and prints a Markdown table per part, slowest first. Exits 1 when
 * a page or panel did not answer as it should, a timed request has no query count, or a box did not
 * receive the keys as typed.
 *
 * ⚑ THROWAWAY STACKS ONLY: it signs in as real accounts, skips each one's welcome tour (saved as
 * seen) and puts off an administrator's setup checklist if they show, and leaves a checked upload
 * behind. It refuses any host but
 * localhost unless BENCH_ALLOW_HOST names it. Run it against a PRODUCTION build (`npm run build &&
 * npm run start`); dev mode says nothing about the deployed app.
 *
 * Run it from the `lesson3-e2e` image (Playwright + Chromium), from the repo root; the full steps
 * are in docs/TESTING.md → "Timing every page":
 *
 *   docker run --rm --network host -v "$PWD/app/scripts:/app/scripts:ro" -v "$BENCH_DIR:/bench" \
 *     -w /app -e BENCH_PASSWORD=… -e BENCH_SERVER_LOG=/bench/server.log \
 *     -e BENCH_OUT=/bench/bench-pages.json lesson3-e2e node scripts/bench-pages.mjs
 *
 * Environment:
 *   BENCH_PASSWORD     the accounts' password (make-big-school.ts prints it)    required
 *   BENCH_URL          app origin                                 default http://localhost:3000
 *   BENCH_SITE_ADMIN / BENCH_SUBJECT_ADMIN / BENCH_EDITOR / BENCH_TEACHER     the four accounts;
 *                      default siteadmin@, subjectadmin10@, teacher001@ (has editing access) and
 *                      teacher002@big-school.test
 *   BENCH_SERVER_LOG   the app's log file, written with QUERY_COUNT=1  required for pages, panels
 *   BENCH_RUNS         timed runs per page (after one warm-up)                       default 3
 *   BENCH_RATES        CPU throttle rates for typing, comma-separated                default 1,4
 *   BENCH_ZIP          a ZIP that replaces files already on the site, for the password box
 *   BENCH_PARTS        which parts to run, of pages, panels and typing  default pages,panels,typing
 *   BENCH_OUT          where to write the JSON                          default bench-pages.json
 */
import { chromium } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'

import {
  REPLACING_ANSWER,
  editScope,
  heaviestPlan,
  median,
  outcomeError,
  panelRowCount,
  panelTriggerId,
  panelsFor,
  parseQueryCounts,
} from './lib/benchPages.mjs'
import { LESSONS_SEARCH, measureTyping, skipWelcome } from './lib/typing.mjs'

const BASE = process.env.BENCH_URL ?? 'http://localhost:3000'
const PASSWORD = process.env.BENCH_PASSWORD
const SERVER_LOG = process.env.BENCH_SERVER_LOG
const RUNS = Number(process.env.BENCH_RUNS ?? '3')
const RATES = (process.env.BENCH_RATES ?? '1,4').split(',').map(Number)
const ZIP = process.env.BENCH_ZIP
const PARTS = (process.env.BENCH_PARTS ?? 'pages,panels,typing').split(',')
const OUT = process.env.BENCH_OUT ?? 'bench-pages.json'
const DOMAIN = 'big-school.test'
// Prefixes every x-bench-id, so a log that also holds earlier runs gives only this run's counts.
const RUN_ID = randomBytes(4).toString('hex')

const USERS = [
  ['siteAdmin', 'Site administrator', process.env.BENCH_SITE_ADMIN ?? `siteadmin@${DOMAIN}`],
  [
    'subjectAdmin',
    'Subject administrator',
    process.env.BENCH_SUBJECT_ADMIN ?? `subjectadmin10@${DOMAIN}`,
  ],
  ['editor', 'Teacher with editing access', process.env.BENCH_EDITOR ?? `teacher001@${DOMAIN}`],
  ['teacher', 'Teacher', process.env.BENCH_TEACHER ?? `teacher002@${DOMAIN}`],
].map(([key, label, email]) => ({ key, label, email }))

const host = new URL(BASE).hostname
if (!['localhost', '127.0.0.1', process.env.BENCH_ALLOW_HOST].includes(host)) {
  console.error(`bench-pages: refusing to run against ${host}; set BENCH_ALLOW_HOST to allow it.`)
  process.exit(2)
}
if (!PASSWORD) {
  console.error('bench-pages: set BENCH_PASSWORD to the password make-big-school.ts printed.')
  process.exit(2)
}
if ((PARTS.includes('pages') || PARTS.includes('panels')) && !SERVER_LOG) {
  console.error('bench-pages: set BENCH_SERVER_LOG to the log of the app run with QUERY_COUNT=1.')
  process.exit(2)
}
if (!(Number.isInteger(RUNS) && RUNS > 0)) {
  console.error('bench-pages: BENCH_RUNS must be a whole number above 0.')
  process.exit(2)
}

async function signIn(browser, { email }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  await page.goto(`${BASE}/login`)
  await page.fill('input[type=email]', email)
  await page.fill('input[type=password]', PASSWORD)
  await page.press('input[type=password]', 'Enter')
  await page
    .waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 })
    .catch(() => {
      throw new Error(`could not sign in as ${email}`)
    })
  // A new account's welcome tour and an administrator's checklist would cover the boxes typed into.
  await skipWelcome(page)
  const cookie = (await context.cookies(BASE)).map(({ name, value }) => `${name}=${value}`)
  return { context, page, cookie: cookie.join('; ') }
}

/**
 * One page request as a browser would send it, with redirects recorded, not followed.
 */
async function timedGet(path, cookie, benchId) {
  const started = performance.now()
  const response = await fetch(`${BASE}${path}`, {
    redirect: 'manual',
    headers: {
      cookie,
      // A browser's same-origin request sends these; the app's CSRF check accepts the session
      // cookie only with one of them when SERVER_URL is set.
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
      'x-bench-id': benchId,
    },
  })
  const ttfbMs = performance.now() - started
  await response.arrayBuffer()
  const totalMs = performance.now() - started
  return {
    status: response.status,
    location: response.headers.get('location'),
    ttfbMs,
    totalMs,
  }
}

async function getJson(path, cookie) {
  const response = await fetch(`${BASE}${path}`, {
    redirect: 'manual',
    headers: { cookie, 'sec-fetch-site': 'same-origin' },
  })
  // A sign-in the app did not accept shows here first, rather than as a table of sign-in redirects.
  if (response.status !== 200) throw new Error(`${path} answered ${response.status}`)
  return response.json()
}

/** The pages each user type opens, from the data read as the Site administrator. */
async function discover(sessions) {
  const adminCookie = sessions.get('siteAdmin').cookie
  const plans = (
    await getJson(
      '/api/lesson-plans?depth=0&pagination=false&select[officialVersion]=true&select[subjectGrade]=true',
      adminCookie,
    )
  ).docs.filter((plan) => plan.officialVersion)
  const decks = (
    await getJson('/api/decks?depth=0&pagination=false&select[lessonPlan]=true', adminCookie)
  ).docs
  if (!plans.length)
    throw new Error('no lesson plans with an Official version: is this big-school?')
  const deckCount = new Map(plans.map((plan) => [plan.id, 0]))
  for (const { lessonPlan } of decks)
    if (deckCount.has(lessonPlan)) deckCount.set(lessonPlan, deckCount.get(lessonPlan) + 1)
  const few = [...plans].sort((a, b) => deckCount.get(a.id) - deckCount.get(b.id) || a.id - b.id)[0]
  const many = heaviestPlan(plans, deckCount)
  const pages = {}
  for (const user of USERS) {
    const { user: me } = await getJson('/api/users/me?depth=0', sessions.get(user.key).cookie)
    // A Teacher may edit nothing; their request shows that they are sent away.
    const editable =
      user.key === 'teacher' ? many : heaviestPlan(plans, deckCount, editScope(me ?? {}))
    if (!editable) throw new Error(`${user.email} may edit no lesson plan with an Official version`)
    const edit =
      user.key === 'teacher'
        ? 'Version edit page (no editing access)'
        : `Version edit page (${deckCount.get(editable.id)} presentations)`
    pages[user.key] = [
      ['lessons', 'Lessons', '/'],
      ['lesson', `Lesson page (${deckCount.get(few.id)} presentations)`, `/lessons/${few.id}`],
      [
        'lesson-decks',
        `Lesson page (${deckCount.get(many.id)} presentations)`,
        `/lessons/${many.id}`,
      ],
      ['manage', 'Manage', '/manage'],
      ['messages', 'Messages', '/messages'],
      ['discussions', 'Discussions', '/discuss'],
      ['guide', 'Guide', '/guide'],
      [
        'version-edit',
        edit,
        `/admin/collections/lesson-bundle-versions/${editable.officialVersion}?edit=1`,
      ],
      ['usage', 'Usage report (all time)', '/api/usage-report?period=all'],
    ].map(([key, label, path]) => ({ key, label, path }))
  }
  return {
    plans: plans.length,
    decks: decks.length,
    fewDecks: { plan: few.id, presentations: deckCount.get(few.id) },
    mostDecks: { plan: many.id, presentations: deckCount.get(many.id) },
    pages,
  }
}

/**
 * Times each `{ user, page }` (one warm-up, then RUNS runs), then pairs every run with its query
 * count from the app's log.
 */
async function timeRequests(sessions, targets) {
  const rows = []
  for (const { user, page } of targets) {
    const { cookie } = sessions.get(user.key)
    const id = (run) => `${RUN_ID}-${user.key}-${page.key}-${run}`
    await timedGet(page.path, cookie, id('warm'))
    const runs = []
    for (let run = 1; run <= RUNS; run++)
      runs.push({ id: id(run), ...(await timedGet(page.path, cookie, id(run))) })
    rows.push({ user, page, runs })
    console.error(
      `bench-pages: ${user.label}, ${page.label}: ${runs.map((r) => Math.round(r.ttfbMs)).join(', ')} ms`,
    )
  }
  // The app logs a request's count when its response closes, just after the last byte.
  await new Promise((resolve) => setTimeout(resolve, 2_000))
  const counts = parseQueryCounts(fs.readFileSync(SERVER_LOG, 'utf8'), RUN_ID)
  return rows.map(({ user, page, runs }) => {
    const queries = runs.map(({ id }) => counts.get(id))
    const statuses = [...new Set(runs.map(({ status }) => status))]
    const error =
      outcomeError(user.key, page.key, runs) ??
      (queries.includes(undefined) ? 'a timed request has no query count' : undefined)
    return {
      user: user.label,
      email: user.email,
      page: page.label,
      path: page.path,
      status: statuses.join('/'),
      location: runs[0].location ?? undefined,
      error,
      ttfbMs: Math.round(median(runs.map(({ ttfbMs }) => ttfbMs))),
      totalMs: Math.round(median(runs.map(({ totalMs }) => totalMs))),
      queries: queries.includes(undefined) ? null : median(queries),
      runs: runs.map(({ ttfbMs, totalMs, status }, index) => ({
        ttfbMs: Math.round(ttfbMs),
        totalMs: Math.round(totalMs),
        status,
        queries: queries[index] ?? null,
      })),
    }
  })
  return [...timed, ...skipped]
}

const timePages = (sessions, targets) =>
  timeRequests(
    sessions,
    USERS.flatMap((user) => targets.pages[user.key].map((page) => ({ user, page }))),
  )

/**
 * Issue 958, the wait after opening: in a fresh Manage page, presses the panel's disclosure buttons
 * as an administrator does and times from the last press until its rows are in. The request for the
 * rows carries this run's x-bench-id, so the app logs its query count as it does a page's. Returns
 * the run, or the error that stopped it. Opening a panel before the page is interactive does nothing,
 * so the page gets the same settling time the typing check gives it.
 */
async function openPanelOnce(context, panel, benchId) {
  const target = new URL(panel.path, BASE)
  const isPanelRequest = (href) => {
    const url = new URL(href)
    return url.pathname === target.pathname && url.search === target.search
  }
  const page = await context.newPage()
  try {
    await page.route(
      (url) => isPanelRequest(url.href),
      (route) =>
        route.continue({ headers: { ...route.request().headers(), 'x-bench-id': benchId } }),
    )
    await page.goto(`${BASE}/manage`)
    await page.waitForTimeout(3_000)
    // A panel that shows only when it has something in it (Replaced plans and presentations) is
    // not on a page with nothing to show: say so instead of waiting for a button that never comes.
    if ((await page.locator(`#${panelTriggerId(panel.open[0])}`).count()) === 0)
      return { absent: true }
    for (const id of panel.open.slice(0, -1)) await page.locator(`#${panelTriggerId(id)}`).click()
    const answered = page.waitForResponse((response) => isPanelRequest(response.url()), {
      timeout: 60_000,
    })
    // If the press below fails, closing the page rejects this wait; without a handler that rejection
    // ends the whole run instead of being reported as this panel's error.
    answered.catch(() => {})
    const started = performance.now()
    await page.locator(`#${panelTriggerId(panel.open.at(-1))}`).click()
    const response = await answered
    await response.finished()
    // A panel with rows shows "Loading…" until they are in; one that loads quietly never shows it,
    // and this check then passes as soon as the answer has arrived.
    await page
      .getByRole('status')
      .filter({ hasText: 'Loading…' })
      .waitFor({ state: 'detached', timeout: 60_000 })
    const waitMs = performance.now() - started
    return {
      status: response.status(),
      waitMs,
      rows: panelRowCount(await response.json().catch(() => null)),
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  } finally {
    await page.close()
  }
}

/** Issue 958: the wait after opening each Manage panel that reads its rows, for each user type with it. */
async function timePanelOpens(sessions) {
  const rows = []
  const skipped = []
  for (const user of USERS) {
    const { context } = sessions.get(user.key)
    for (const panel of panelsFor(user.key)) {
      const id = (run) => `${RUN_ID}-${user.key}-${panel.key}-${run}`
      if ((await openPanelOnce(context, panel, id('warm'))).absent) {
        skipped.push({
          user: user.label,
          panel: panel.label,
          skipped: 'not on the page: nothing in it',
        })
        console.error(`bench-pages: ${user.label}, ${panel.label}: not on the page, skipped`)
        continue
      }
      const runs = []
      for (let run = 1; run <= RUNS; run++)
        runs.push({ id: id(run), ...(await openPanelOnce(context, panel, id(run))) })
      rows.push({ user, panel, runs })
      console.error(
        `bench-pages: ${user.label}, ${panel.label}: ${runs.map((r) => (r.error ? r.error : `${Math.round(r.waitMs)} ms`)).join(', ')}`,
      )
    }
  }
  // As for pages: the app logs a request's count when its response closes.
  await new Promise((resolve) => setTimeout(resolve, 2_000))
  const counts = parseQueryCounts(fs.readFileSync(SERVER_LOG, 'utf8'), RUN_ID)
  const timed = rows.map(({ user, panel, runs }) => {
    const queries = runs.map(({ id }) => counts.get(id))
    const waits = runs.filter(({ waitMs }) => waitMs !== undefined).map(({ waitMs }) => waitMs)
    const error =
      runs.find(({ error }) => error)?.error ??
      outcomeError(user.key, panel.key, runs) ??
      (queries.includes(undefined) ? 'a timed request has no query count' : undefined) ??
      (runs.some(({ rows }) => rows === undefined) ? 'the answer has no rows' : undefined)
    return {
      user: user.label,
      email: user.email,
      panel: panel.label,
      path: panel.path,
      status: [...new Set(runs.map(({ status = 'error' }) => status))].join('/'),
      error,
      waitMs: waits.length === runs.length ? Math.round(median(waits)) : null,
      queries: queries.includes(undefined) ? null : median(queries),
      rows: runs.at(-1).rows ?? null,
      runs: runs.map(({ waitMs, status, rows }, index) => ({
        waitMs: waitMs === undefined ? null : Math.round(waitMs),
        status: status ?? 'error',
        rows: rows ?? null,
        queries: queries[index] ?? null,
      })),
    }
  })
  return [...timed, ...skipped]
}

/** Checks BENCH_ZIP on Upload ARES files and waits for the password box (needs a replacement). */
async function checkBigZip(page) {
  await page
    .locator('.ares-upload__fields input[type=file]:not([webkitdirectory])')
    .first()
    .setInputFiles(ZIP)
  await page.getByRole('button', { name: 'Upload and review' }).click()
  const decide = page.locator('.ares-upload__decide')
  await decide.waitFor({ timeout: 20 * 60_000 })
  const password = decide.locator('input[type=password]')
  if (await password.count()) return
  // Changed files wait for an answer: Replace for plans and presentations that take over an Official,
  // Update them for the rest (pictures). Either makes the import replace files. One at a time: an
  // answer can hide another question.
  for (let tries = 0; tries < 5; tries++) {
    const radio = decide.getByRole('radio', { name: REPLACING_ANSWER, checked: false }).first()
    if (!(await radio.count())) break
    await radio.check()
  }
  const recheck = decide.getByRole('button', { name: 'Check these choices' })
  if (await recheck.count()) await recheck.click()
  await password.waitFor({ timeout: 20 * 60_000 }).catch(() => {
    throw new Error('no password box: this ZIP replaces nothing on the site (see docs/TESTING.md)')
  })
}

const BOXES = [
  LESSONS_SEARCH,
  {
    label: 'Manage: delete a presentation, search',
    path: '/manage?open=presentations,presentations.delete',
    selector: 'input[aria-label="Search presentations to delete"]',
    text: 'mitochondria',
  },
  {
    label: 'Manage: Add people, first name',
    path: '/manage?open=users,users.import-teachers',
    selector: 'input[name^="firstName-"]',
    text: 'Wanjiku Achieng',
  },
  {
    label: 'Upload ARES files: password, after checking a big ZIP',
    path: '/ares-upload',
    prepare: checkBigZip,
    skip: ZIP ? undefined : 'set BENCH_ZIP',
    selector: '.ares-upload__decide input[type=password]',
    // Never sent: nothing presses Import.
    text: 'not the real password',
  },
]

async function timeTyping(page) {
  const results = []
  for (const box of BOXES) {
    const result = { box: box.label, path: box.path, keys: box.text.length }
    results.push(result)
    if (box.skip) {
      result.skipped = box.skip
      continue
    }
    try {
      await page.goto(`${BASE}${box.path}`)
      if (box.prepare) await box.prepare(page)
      const field = page.locator(box.selector).first()
      await field.waitFor({ timeout: 60_000 })
      await page.waitForTimeout(3_000)
      await field.scrollIntoViewIfNeeded()
      await field.click()
      await page.keyboard.press('End')
      const { delivered, passes } = await measureTyping(page, box.selector, {
        text: box.text,
        rates: RATES,
      })
      Object.assign(result, passes)
      if (!delivered) result.error = 'input not delivered as typed'
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error)
    }
    console.error(`bench-pages: typed into ${box.label}${result.error ? `: ${result.error}` : ''}`)
  }
  return results
}

function pageTable(pages) {
  const lines = [
    '| Page | User type | Status | Time to first byte (ms) | Whole page (ms) | SQL queries |',
    '| --- | --- | --- | ---: | ---: | ---: |',
  ]
  for (const row of [...pages].sort((a, b) => b.ttfbMs - a.ttfbMs)) {
    const answer = row.location ? `${row.status} → ${row.location}` : row.status
    const status = row.error ? `${answer} ⚠ ${row.error}` : answer
    lines.push(
      `| ${row.page} | ${row.user} | ${status} | ${row.ttfbMs} | ${row.totalMs} | ${row.queries ?? '–'} |`,
    )
  }
  return lines.join('\n')
}

function panelTable(panels) {
  const lines = [
    '| Panel opened | User type | Status | Rows | Wait for rows after opening (ms) | SQL queries |',
    '| --- | --- | --- | ---: | ---: | ---: |',
  ]
  for (const row of [...panels].sort((a, b) => (b.waitMs ?? 0) - (a.waitMs ?? 0))) {
    if (row.skipped) {
      lines.push(`| ${row.panel} | ${row.user} | skipped (${row.skipped}) | – | – | – |`)
      continue
    }
    const status = row.error ? `${row.status} ⚠ ${row.error}` : row.status
    lines.push(
      `| ${row.panel} | ${row.user} | ${status} | ${row.rows ?? '–'} | ${row.waitMs ?? '–'} | ${row.queries ?? '–'} |`,
    )
  }
  return lines.join('\n')
}

function typingTable(typing) {
  const head = RATES.map((rate) => `${rate}× median / p90 / p95 / max (ms)`)
  const lines = [
    `| Text box | ${head.join(' | ')} |`,
    `| --- | ${RATES.map(() => '---:').join(' | ')} |`,
  ]
  const slowest = (row) =>
    Math.max(0, ...RATES.map((rate) => Number(row[`cpu${rate}x`]?.p90Ms) || 0))
  for (const row of [...typing].sort((a, b) => slowest(b) - slowest(a))) {
    const cells = RATES.map((rate) => {
      const pass = row[`cpu${rate}x`]
      if (!pass) return row.skipped ? `skipped (${row.skipped})` : (row.error ?? '–')
      if (pass.error) return pass.error
      return `${pass.medianMs} / ${pass.p90Ms} / ${pass.p95Ms} / ${pass.maxMs ?? '<16'}`
    })
    lines.push(`| ${row.box} | ${cells.join(' | ')} |`)
  }
  return lines.join('\n')
}

const browser = await chromium.launch()
try {
  const sessions = new Map()
  for (const user of USERS) sessions.set(user.key, await signIn(browser, user))
  const result = { date: new Date().toISOString(), base: BASE, runs: RUNS, rates: RATES }
  if (PARTS.includes('pages')) {
    result.data = await discover(sessions)
    result.pages = await timePages(sessions, result.data)
    for (const row of result.pages.filter(({ error }) => error))
      console.error(`bench-pages: ${row.user}, ${row.page}: ${row.error}`)
  }
  if (PARTS.includes('panels')) {
    result.panels = await timePanelOpens(sessions)
    for (const row of result.panels.filter(({ error }) => error))
      console.error(`bench-pages: ${row.user}, ${row.panel}: ${row.error}`)
  }
  if (
    [...(result.pages ?? []), ...(result.panels ?? [])].some(({ error }) =>
      error?.includes('query count'),
    )
  )
    console.error(
      'bench-pages: is the app running with QUERY_COUNT=1 and logging to BENCH_SERVER_LOG?',
    )
  if (PARTS.includes('typing')) result.typing = await timeTyping(sessions.get('siteAdmin').page)
  fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`)
  if (result.pages) console.log(`${pageTable(result.pages)}\n`)
  if (result.panels) console.log(`${panelTable(result.panels)}\n`)
  if (result.typing) console.log(`${typingTable(result.typing)}\n`)
  console.log(`bench-pages: wrote ${OUT}`)
  const failed = [result.pages, result.panels, result.typing].some((rows) =>
    rows?.some((row) => row.error),
  )
  if (failed) process.exitCode = 1
} finally {
  await browser.close()
}
