import { defineConfig, devices } from '@playwright/test'

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
import 'dotenv/config'

import {
  AGENTD_E2E_WEB_SERVER_TIMEOUT_MS,
  agentdE2eEnv,
  needsNodeEsmFixes,
  registerNodeEsmFixes,
} from './tests/helpers/e2eConfig'

// agentd runs these tests between coder rounds with no .env (docs/AGENTD-SANDBOX.md). Its settings
// are chosen in tests/helpers/e2eConfig.ts; with E2E_BASE_URL (CI) or a local run, agentdEnv is null.
const agentdEnv = agentdE2eEnv(process.env)
if (needsNodeEsmFixes(process.env)) registerNodeEsmFixes()
// The test process seeds fixtures through the Local API, so it needs the same database as the app.
if (agentdEnv) Object.assign(process.env, agentdEnv)

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: './tests/e2e',
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* ONE worker, always. `setupRoleFixture` opens with a namespace-wide purge, so two spec files in
     parallel workers delete each other's fixtures. CI already ran serial; this makes local match it.
     See DECISIONS 2026-08-04 (late), and the cross-reference in tests/helpers/fixtures.ts. */
  workers: 1,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  // agentd reads the run's stdout, and the HTML reporter prints no failure details there.
  reporter: agentdEnv ? 'line' : 'html',
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    // baseURL: 'http://localhost:3000',

    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], channel: 'chromium' },
    },
  ],
  // Local default: stand up the dev server. When E2E_BASE_URL points at an already-running stack
  // (e.g. the Rock over Tailscale, with DATABASE_URI tunnelled for fixture seeding — see the spec
  // headers), no local server is wanted: the specs read E2E_BASE_URL themselves.
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: 'npm run dev',
        reuseExistingServer: true,
        url: 'http://localhost:3000',
        ...(agentdEnv ? { env: agentdEnv, timeout: AGENTD_E2E_WEB_SERVER_TIMEOUT_MS } : {}),
      },
})
