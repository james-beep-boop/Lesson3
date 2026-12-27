/**
 * Strict, nonce-based CSP for every DOCUMENT route (Codex 2026-07-05 #2, Phase 5 A3).
 *
 * The next.config baseline CSP deliberately omitted `default-src`/`script-src` because Next.js
 * hydrates via inline scripts — a strict policy needs a per-request nonce, which static
 * `headers()` rules can't mint. This proxy closes that gap: it generates a nonce per
 * request, sets the full policy on the RESPONSE, and forwards the same policy as a REQUEST
 * header — Next's app renderer reads the nonce from the incoming `content-security-policy`
 * header (`getScriptNonceFromHeader`, verified in installed next@16 app-render.js) and stamps it
 * onto every framework/inline script it emits, on both surfaces (frontend AND the Payload admin,
 * whose root layout injects no raw <script> of its own — verified @payloadcms/next dist).
 *
 * This also gates RSC, prefetches and server actions while a copied-school decision is pending.
 * Payload's REST route checks that flag itself so uploads bypass Next's proxy body buffering.
 *
 * Directive notes:
 *   - `script-src 'nonce-…' 'strict-dynamic'`: nonce admits Next's bootstrap scripts;
 *     strict-dynamic lets those load the chunk graph. `'self'` is the fallback for pre-CSP3
 *     browsers (ignored by browsers that honor strict-dynamic).
 *   - `style-src 'unsafe-inline'`: React style attributes + the app's few inline <style>
 *     elements (e.g. AdminHeaderMenu's role-scoped CSS). Style injection is not the XSS class
 *     this policy is containing; scripts stay nonce-only.
 *   - `connect-src` adds exactly `https://kenyalessons.org/versions.json` (issue 900); nothing else
 *     outside this server.
 *   - dev adds `'unsafe-eval'` + ws: (HMR/react-refresh); production never includes them.
 *   - object-src/base-uri/frame-ancestors/form-action carry over from the old baseline CSP.
 *
 * Known, accepted caveat (browser-verified 2026-07-05): the ONLY build-time-prerendered documents
 * are Next's `_not-found`/`_global-error` shells (every real route is dynamic — auth). Their HTML
 * is minted at build time, so it carries no nonce and their scripts are blocked: a DIRECT load of
 * an unknown URL shows the (pure-text, zero-interactivity) 404 page unhydrated, with console
 * noise. Client-side navigation to an unknown route renders not-found in the already-hydrated
 * document and is unaffected. Not worth forcing those shells dynamic for.
 *
 * Runtime (2026-10-21): this file was `src/middleware.ts` until Next 16 deprecated that name. Unlike
 * middleware, which defaulted to Edge, a proxy ALWAYS runs on Node.js and refuses a `runtime`
 * segment config at build (verified in installed next@16.4.2 `get-page-static-info.js` and
 * `entries.js`) — so declare none. Nothing here is Edge-only: `crypto.getRandomValues`, `btoa` and
 * `Headers` are Node 24 globals. Reaching Postgres is now technically possible here; that does NOT
 * reopen DESIGN-next-direction-2026-08-19 §B — the public-library flag is still resolved in the
 * route handler, where the 404 boundary lives (DECISIONS 2026-10-21).
 */
import { NextResponse, type NextRequest } from 'next/server'
import { payloadStartupResponse } from './app/siteUnavailable'
import { isClassroomKeyRequest } from './lib/classroomManager'
import { COPIED_SERVER_PATH, isCopiedServer } from './lib/copiedServer'
import { PUBLISHED_VERSIONS_URL } from './lib/publishedVersions'

export async function proxy(request: NextRequest): Promise<Response> {
  const path = request.nextUrl.pathname.replace(/\/$/, '') || '/'
  const document = request.method === 'GET' || request.method === 'HEAD'
  const noStore = { 'Cache-Control': 'no-store' }
  // Classroom Navigator's school key opens no page and no server action (issue 1090).
  if (isClassroomKeyRequest(request.headers)) {
    return NextResponse.json({ error: 'not_signed_in' }, { status: 401, headers: noStore })
  }
  let copied = false
  // Check before streaming documents or dispatching a server action.
  const unavailable = await payloadStartupResponse(async (payload) => {
    copied = await isCopiedServer(payload)
  })
  if (unavailable) return unavailable
  if (copied) {
    if (document && path !== COPIED_SERVER_PATH) {
      const destination = request.nextUrl.clone()
      destination.pathname = COPIED_SERVER_PATH
      destination.search = ''
      return NextResponse.redirect(destination, { headers: noStore })
    }
    if (!document) {
      return NextResponse.json(
        { message: 'Open the copied-server page to continue.' },
        { status: 409, headers: noStore },
      )
    }
  }
  if (
    path === '/_next/image' ||
    request.headers.has('next-router-prefetch') ||
    request.headers.get('purpose') === 'prefetch'
  ) {
    return NextResponse.next()
  }

  const nonceBytes = new Uint8Array(16)
  crypto.getRandomValues(nonceBytes)
  const nonce = btoa(String.fromCharCode(...nonceBytes))

  const dev = process.env.NODE_ENV !== 'production'
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    // One outside address: Kenya Lessons' small version list, which an Offline school's phone
    // check reads in the browser (issue 900). The exact file, not the whole site.
    `connect-src 'self' ${PUBLISHED_VERSIONS_URL}${dev ? ' ws: wss:' : ''}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ')

  const requestHeaders = new Headers(request.headers)
  // Next's renderer extracts the nonce from THIS header and stamps its inline/framework scripts.
  requestHeaders.set('content-security-policy', csp)

  const response = NextResponse.next({ request: { headers: requestHeaders } })
  response.headers.set('Content-Security-Policy', csp)
  return response
}

export const config = {
  // robots.txt depends only on the environment, so it stays out of the startup and copied-server
  // gates: crawlers get the plain-text policy even while the site cannot start (issue 873).
  matcher: [
    '/((?!api/|_next/static/|favicon\\.ico$|icon\\.svg$|icon-32\\.png$|logos/boresha-icon\\.svg$|robots\\.txt$).*)',
  ],
}
