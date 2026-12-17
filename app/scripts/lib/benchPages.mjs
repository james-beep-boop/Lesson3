/**
 * The parts of `bench-pages.mjs` that need no browser or server, kept here so unit tests pin them
 * (`tests/unit/benchPages.spec.ts`).
 */

/** The middle value; for an even count, the mean of the middle two. */
export function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/**
 * benchId → queries, from the app's `query count` log lines (QUERY_COUNT=1, `src/lib/queryCount.ts`).
 * Only ids of this invocation (`${runId}-…`) count, so an older run's lines in the same log are never
 * paired with this run's timings.
 */
export function parseQueryCounts(logText, runId) {
  const counts = new Map()
  for (const line of logText.split('\n')) {
    if (!line.includes('"query count"')) continue
    let record
    try {
      record = JSON.parse(line.slice(line.indexOf('{')))
    } catch {
      continue // Not one of ours (a line that only mentions it).
    }
    if (record.msg === 'query count' && record.benchId?.startsWith(`${runId}-`))
      counts.set(record.benchId, record.queries)
  }
  return counts
}

/**
 * What each user type should get from each page. A Teacher has no Manage (the admin panel sends
 * them home with a redirect) and, with editing access or not, no usage report (403). Everything
 * else is a 200.
 */
export function expectedOutcome(userKey, pageKey) {
  if (pageKey === 'usage' && (userKey === 'editor' || userKey === 'teacher')) return { status: 403 }
  if (userKey === 'teacher' && (pageKey === 'manage' || pageKey === 'version-edit'))
    return { redirect: true }
  return { status: 200 }
}

/** Why these runs are not what that user type should get from that page, or undefined. */
export function outcomeError(userKey, pageKey, runs) {
  const expected = expectedOutcome(userKey, pageKey)
  for (const { status, location } of runs) {
    if (expected.redirect) {
      if (status < 300 || status >= 400) return `expected a redirect, got ${status}`
      // A redirect to sign-in means the session was refused, not that the page is off limits.
      if (!location || new URL(location, 'http://x').pathname.startsWith('/login'))
        return `expected a redirect away from the page, got ${status} → ${location}`
    } else if (status !== expected.status) {
      return `expected ${expected.status}, got ${status}${location ? ` → ${location}` : ''}`
    }
  }
  return undefined
}

/** The subject-grade ids a user may edit in, or 'all' for a Site administrator. */
export function editScope(user) {
  if (user.roles?.includes('siteAdmin')) return 'all'
  return new Set(
    (user.assignments ?? []).map(({ subjectGrade }) =>
      typeof subjectGrade === 'object' ? subjectGrade.id : subjectGrade,
    ),
  )
}

/**
 * The plan with the most presentations that this scope may edit (ties: highest id), or undefined.
 * `plans` are `{ id, subjectGrade, officialVersion }`; `deckCount` maps plan id → presentations.
 * @param {'all' | Set<number>} [scope]
 */
export function heaviestPlan(plans, deckCount, scope = 'all') {
  let best
  for (const plan of plans) {
    if (scope !== 'all' && !scope.has(plan.subjectGrade)) continue
    const better =
      !best ||
      deckCount.get(plan.id) > deckCount.get(best.id) ||
      (deckCount.get(plan.id) === deckCount.get(best.id) && plan.id > best.id)
    if (better) best = plan
  }
  return best
}

/**
 * Answers on Upload ARES files that make the import replace files on the site, so the password box
 * shows: "Replace (start again at 1.0.0)" for plans and presentations that take over an Official, and
 * "Update them" for other changed files (pictures, Quick Checks). Never "Add as a new version" or
 * "Don't update these".
 */
export const REPLACING_ANSWER = /^(Replace \(start again at 1\.0\.0\)|Update them)$/
