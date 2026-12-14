/**
 * Search engine indexing (SPEC §11, issue 873). Off by default on every installation: lesson plans
 * already need sign-in, so the only pages a search engine could list are the sign-in screens. An
 * operator turns it on with `SEARCH_ENGINE_INDEXING=1` only when the site goes public (the planned
 * public library, `docs/DESIGN-public-library.md`). Independent of `PUBLIC_LIBRARY_ENABLED`.
 *
 * While it is off, three signals tell search engines to stay away:
 *   - an `X-Robots-Tag` header on every HTTP response ({@link installNoindexHeader});
 *   - a robots meta tag on every HTML page ({@link robotsMetadata}, and Payload's `admin.meta.robots`);
 *   - `Disallow: /` in `/robots.txt` (`app/robots.ts`).
 *
 * ⚑ WHY THE HEADER IS NOT IN `next.config.ts` `headers()`. Next evaluates `headers()` during
 * `next build` and writes the result into the routes manifest, so a value read from the environment
 * there would be fixed inside the Docker image. The header is instead added by a Node HTTP
 * diagnostics hook installed from `instrumentation.ts` at server start, which reads the runtime
 * environment and reaches every response: pages, `/api/*`, static files and 404s alike (the proxy
 * skips `/api/` and the icons, so it could not carry it either).
 */
import { channel } from 'node:diagnostics_channel'
import type { ServerResponse } from 'node:http'

export const NOINDEX = 'noindex, nofollow'

/**
 * Is search engine indexing switched on? Only the exact string `'1'` turns it on, like
 * `isPublicLibraryEnabled()`: `0`, `false`, `no` and typos all leave it off.
 */
export const isSearchEngineIndexingAllowed = (): boolean =>
  process.env.SEARCH_ENGINE_INDEXING === '1'

/** The `robots` metadata for a Next layout: `noindex, nofollow` while indexing is off. */
export const robotsMetadata = (): { robots: string | null } => ({
  robots: isSearchEngineIndexingAllowed() ? null : NOINDEX,
})

const KEY = Symbol.for('lesson3.noindexHeader')

/**
 * Adds `X-Robots-Tag: noindex, nofollow` to every response this Node process serves, unless
 * indexing is on. Safe to call more than once (dev reloads the instrumentation module).
 */
export function installNoindexHeader(): void {
  if (isSearchEngineIndexingAllowed()) return
  const state = globalThis as typeof globalThis & { [KEY]?: true }
  if (state[KEY]) return
  state[KEY] = true
  channel('http.server.request.start').subscribe((message) => {
    const { response } = message as { response: ServerResponse }
    response.setHeader('X-Robots-Tag', NOINDEX)
  })
}
