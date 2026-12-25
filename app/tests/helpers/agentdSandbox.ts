/**
 * True inside agentd's sandbox: the coder's `npm run test:int` and `scripts/agentd-check.sh`, both
 * of which use agentd's private Postgres (`AGENTD_DATABASE_URL`, see `vitest.setup.ts`). That
 * sandbox has no network, so there is no PDF converter (Gotenberg), and its database URL names a
 * Unix socket (`postgres://user@/db?host=/path`), which `new URL()` cannot parse.
 *
 * A test that needs one of those starts with `skip(inAgentdSandbox, AGENTD_SANDBOX_SKIP)` (Vitest's
 * test context). CI never sets `AGENTD_DATABASE_URL`, so the CI stack still runs every one of them.
 */
export const inAgentdSandbox = Boolean(process.env.AGENTD_DATABASE_URL)

export const AGENTD_SANDBOX_SKIP = 'needs the PDF converter or a TCP database: CI runs it'
