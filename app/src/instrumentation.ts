/**
 * Next.js instrumentation module (stable since Next 15; hook shape verified against installed
 * next@16 `server/instrumentation/types.d.ts`). See lib/errorTracking for the tracker.
 *
 *   - `register()` — runs once per server runtime at boot, at runtime (not during `next build`), so
 *     the environment it reads is the running container's.
 *   - `onRequestError()` — Next invokes it for every unhandled error in renders, route
 *     handlers, server actions and proxies; forwards to the tracker with route context only
 *     (the request HEADERS Next passes are deliberately dropped — they carry auth cookies).
 *
 * Both guard on NEXT_RUNTIME === 'nodejs' with dynamic imports so the edge-runtime bundle never
 * pulls in `@sentry/node`. No app code runs on Edge since `src/proxy.ts` replaced the middleware
 * (2026-10-21; proxy is Node-only), but Next still compiles this file for both runtimes
 * (`runDependingOnPageType` in installed next@16.4.2 `build/entries.js`), so the guard stays.
 */
import type { Instrumentation } from 'next'

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // First, so the X-Robots-Tag header is on every response from the start (issue 873).
    const { installNoindexHeader } = await import('./lib/searchEngineIndexing')
    installNoindexHeader()
    const { installLoginClientTracking } = await import('../scripts/login-client.mjs')
    installLoginClientTracking(process.env.AUTH_TRUSTED_PROXY_CIDRS ?? '')
    // After the tracking above: this port asks it who is calling (issue 1090).
    const { startServerOnlyPort } = await import('./lib/serverOnlyPort')
    startServerOnlyPort()
    const { initErrorTracking } = await import('./lib/errorTracking')
    initErrorTracking()
    const { sweepExpiredAresUploads } = await import('./ingest/aresUpload/uploadTempDirectory')
    await sweepExpiredAresUploads().catch((error) =>
      console.error('Could not clean up old ARES uploads.', error),
    )
    if (process.env.NEXT_PHASE !== 'phase-production-build') {
      try {
        const [{ getPayload }, { default: config }] = await Promise.all([
          import('payload'),
          import('./payload.config'),
        ])
        const startJobs = async () => {
          try {
            // Finish onInit (including job recovery) first. If a page is already initializing
            // Payload, passing cron to that pending call would only join it without enabling crons.
            await getPayload({ config })
            await getPayload({ config, cron: true })
          } catch (error) {
            // onInit logged this refusal. Leave further checks to requests so the background
            // runner cannot open a refused public server when another process adds a user.
            // Match by name because a request can start Payload from another server chunk.
            if (error instanceof Error && error.name === 'PayloadBootRefusal') return
            // Payload clears a failed initialization. Retry independently of incoming requests.
            console.error('Could not start Payload jobs. Retrying in 5 seconds.')
            setTimeout(() => void startJobs(), 5_000).unref()
          }
        }
        void startJobs()
      } catch {
        console.error('Could not load Payload for the job runner.')
      }
    }
  }
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { captureException } = await import('./lib/errorTracking')
    captureException(error, {
      path: request.path,
      method: request.method,
      routerKind: context.routerKind,
      routePath: context.routePath,
      routeType: context.routeType,
    })
  }
}
