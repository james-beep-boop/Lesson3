/**
 * Search engine indexing (SPEC §11, issue 873). Off by default on every installation: lesson plans
 * already need sign-in, so the only pages a search engine could list are the sign-in screens. An
 * operator turns it on with `SEARCH_ENGINE_INDEXING=1` only when the site goes public (the planned
 * public library, `docs/DESIGN-public-library.md`). Independent of `PUBLIC_LIBRARY_ENABLED`.
 *
 * While it is off, three signals tell search engines to stay away:
 *   - an `X-Robots-Tag` header on every HTTP response ({@link installNoindexHeader});
 *   - a robots meta tag on every HTML page ({@link robotsMetadata} in the layouts, Payload's
 *     `admin.meta.robots`, and {@link robotsMetaTag} in the hand-written startup and preview pages);
 *   - `Disallow: /` in `/robots.txt` (`app/robots.ts`, kept out of `proxy.ts` so it answers even
 *     while the site cannot start or a copied-school decision is pending).
 *
 * ⚑ WHY THE HEADER IS NOT IN `next.config.ts` `headers()`. Next evaluates `headers()` during
 * `next build` and writes the result into the routes manifest, so a value read from the environment
 * there would be fixed inside the Docker image. The header is instead added by Node's HTTP server
 * itself, installed from `instrumentation.ts` at server start, which reads the runtime environment
 * and reaches every response: pages, `/api/*`, static files and 404s alike (the proxy skips `/api/`
 * and the icons, so it could not carry it either).
 *
 * ⚑ WHY AT `writeHead` AND NOT ON REQUEST START. Next starts listening before it runs
 * `register()`, and holds early requests until it is ready. Those requests have already started, so
 * a request-start hook installed in `register()` would miss them. Every response's headers are
 * written through `ServerResponse.prototype.writeHead` (Node's implicit-header path calls it too),
 * and none of the held responses has written its headers yet, so wrapping it covers them as well.
 */
import { ServerResponse } from 'node:http'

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

/** The robots meta tag for a hand-written HTML page; empty while indexing is on. */
export const robotsMetaTag = (): string =>
  isSearchEngineIndexingAllowed() ? '' : `<meta name="robots" content="${NOINDEX}">`

const KEY = Symbol.for('lesson3.noindexHeader')

/**
 * Adds `X-Robots-Tag: noindex, nofollow` to every response this Node process serves, unless
 * indexing is on. Safe to call more than once (dev reloads the instrumentation module).
 */
export function installNoindexHeader(): void {
  if (isSearchEngineIndexingAllowed()) return
  const proto = ServerResponse.prototype as ServerResponse & { [KEY]?: true }
  if (proto[KEY]) return
  proto[KEY] = true
  const writeHead = proto.writeHead
  proto.writeHead = function (this: ServerResponse, ...args: Parameters<typeof writeHead>) {
    if (!this.headersSent) this.setHeader('X-Robots-Tag', NOINDEX)
    return writeHead.apply(this, args)
  } as typeof writeHead
}
