/**
 * What `playwright.config.ts` changes when agentd runs the browser tests itself between coder rounds
 * (spark-agents `coder_browser`; see docs/AGENTD-SANDBOX.md → "Browser tests between rounds").
 *
 * agentd runs `node_modules/.bin/playwright test` directly, in a worktree with no `.env`. It sets
 * `AGENTD_DATABASE_URL` (an empty Postgres) and, when Gotenberg is on, `AGENTD_GOTENBERG_URL`. CI sets
 * `E2E_BASE_URL` and runs `npm run test:e2e`; neither path changes here.
 *
 * Kept free of Payload and of side effects on import, so `tests/unit/e2eConfig.spec.ts` can test it.
 */
import { registerHooks } from 'node:module'

/** A test-only secret for the app agentd starts. The database is throwaway, so it guards nothing. */
export const AGENTD_E2E_PAYLOAD_SECRET = 'agentd-e2e-test-secret-not-for-production'

/** The first `next dev` compile can pass Playwright's 60 s default. agentd's whole check is capped. */
export const AGENTD_E2E_WEB_SERVER_TIMEOUT_MS = 180_000

type Env = Record<string, string | undefined>

/**
 * The variables the app and the test process need in agentd's worktree, or null when agentd is not
 * running the tests (no `AGENTD_DATABASE_URL`, or CI's `E2E_BASE_URL` is set).
 */
export function agentdE2eEnv(env: Env): Record<string, string> | null {
  if (env.E2E_BASE_URL) return null
  return agentdAppEnv(env)
}

/**
 * Whether `guidePictures.e2e.spec.ts` replaces the pictures the Guide shows, in `public/guide/steps/`,
 * instead of only leaving them with the test results: when asked to, and in agentd's browser check between
 * coder rounds (issue 1450). agentd deletes what that check made straight after it, so the pictures to
 * commit come from the files it saves when CI fails, under `.agentd/ci/<run>/` (David, 2026-12-31).
 */
export function writesGuidePictures(env: Env): boolean {
  return env.GUIDE_PICTURES_WRITE === '1' || agentdE2eEnv(env) !== null
}

/** App settings for an agentd-run test suite, independent of how the suite starts the app. */
export function agentdAppEnv(env: Env): Record<string, string> | null {
  const databaseUri = env.AGENTD_DATABASE_URL
  if (!databaseUri) return null
  return {
    DATABASE_URI: databaseUri,
    PAYLOAD_SECRET: AGENTD_E2E_PAYLOAD_SECRET,
    ...(env.AGENTD_GOTENBERG_URL ? { GOTENBERG_URL: env.AGENTD_GOTENBERG_URL } : {}),
  }
}

/** The app startup decision and shared settings for agentd's Vitest HTTP run. */
export function agentdHttpSetup(
  env: Env,
): { appEnv: Record<string, string>; baseUrl: string } | null {
  if (!env.AGENTD_DATABASE_URL || env.E2E_BASE_URL) return null
  const appEnv = agentdAppEnv(env)
  if (!appEnv) return null
  return { appEnv, baseUrl: 'http://127.0.0.1:3000' }
}

/**
 * Whether the config must add the two fixes Node's ESM loader needs for this test code (see
 * `registerNodeEsmFixes`). `npm run test:e2e` loads `tsx/esm` instead, which does both, so the
 * fixes are skipped there, and in CI, which always runs that script.
 */
export function needsNodeEsmFixes(env: Env): boolean {
  return !env.E2E_BASE_URL && !env.NODE_OPTIONS?.includes('tsx/esm')
}

/**
 * Two fixes for Node's strict ESM loader, which cannot load the e2e import graph as it is:
 *  - an extensionless import (`next/navigation`, `./helper`) resolves to the first of `.ts`, `.tsx`,
 *    `.js`, `/index.ts`, `/index.js` that exists;
 *  - a JSON import without `with { type: 'json' }` is loaded as JSON.
 * Hooks registered later run first, and this one passes everything else on, so Playwright still
 * transforms the `.ts` files and keeps their source locations. (`tsx/esm` would take over the `.ts`
 * files and lose those locations.)
 */
export function registerNodeEsmFixes(): void {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context)
      } catch (err) {
        const code = (err as { code?: string }).code
        if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'ERR_UNSUPPORTED_DIR_IMPORT') throw err
        for (const suffix of ['.ts', '.tsx', '.js', '/index.ts', '/index.js']) {
          try {
            return nextResolve(specifier + suffix, context)
          } catch {
            // Not this spelling; try the next one.
          }
        }
        throw err
      }
    },
    load(url, context, nextLoad) {
      if (url.endsWith('.json') && !context.importAttributes?.type) {
        return nextLoad(url, { ...context, importAttributes: { type: 'json' } })
      }
      return nextLoad(url, context)
    },
  })
}
