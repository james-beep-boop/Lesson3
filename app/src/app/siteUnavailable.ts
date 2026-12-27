import { appToken } from '@/lib/appToken'
import { PRODUCT_NAME, SUITE_NAME } from '@/lib/productName'
import { publicLibraryBootRefusal } from '@/lib/publicLibrary'
import { firstUserBootRefusal } from '@/lib/publicPosture'
import { robotsMetaTag } from '@/lib/searchEngineIndexing'
import type { Payload } from 'payload'

// Match the full refusal and log only the trusted message from this list. Other errors can
// contain credentials in their message, stack or nested causes.
const bootRefusalMessages = [
  firstUserBootRefusal({ serverUrl: 'https://example.test', userCount: 0, allowBootstrap: false }),
  publicLibraryBootRefusal({ enabled: true, serverUrl: undefined }),
  'PAYLOAD_SECRET is required in production (refusing to boot with an empty secret).',
]

// This document has no dependencies on the app renderer, Payload or the database. It cannot load the
// stylesheets either, so it reads the header's colours from `app-tokens.scss` (`appToken`). Its one file is
// the header's icon, which the proxy's matcher lets through (issue 1305).
const unavailablePage = () => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${robotsMetaTag()}
  <title>This site isn't ready yet — ${PRODUCT_NAME}</title>
  <style>
    body { margin: 0; color: #1a1a1a; background: #f6f7f8; font: 1rem/1.55 system-ui, sans-serif; }
    header { display: flex; align-items: center; gap: 8px; padding: 12px 20px;
      border-bottom: 4px solid ${appToken('green')}; color: #fff; background: ${appToken('header-bg')}; }
    .brand { font-size: 20px; font-weight: 700; line-height: 1.2; }
    .icon { box-sizing: border-box; flex-shrink: 0; padding: 2px; border-radius: ${appToken('radius')};
      background: ${appToken('surface')}; }
    .suite { font-size: 12px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
    main { max-width: 40rem; margin: 0 auto; padding: clamp(2rem, 8vh, 4rem) 1.25rem; }
    h1 { margin: 0 0 1rem; color: ${appToken('navy')}; font-size: clamp(1.75rem, 5vw, 2.15rem); line-height: 1.2; }
    h1::after { content: ''; display: block; width: 3rem; height: 4px; margin-top: 8px; border-radius: 6px;
      background: ${appToken('gold')}; }
  </style>
</head>
<body>
  <header class="brand">
    <img class="icon" src="/logos/boresha-icon.svg" alt="" width="44" height="44">
    <div><div class="suite">${SUITE_NAME}</div>${PRODUCT_NAME}</div>
  </header>
  <main>
    <h1>This site isn't ready yet</h1>
    <p>The server could not start.</p>
    <p>If you look after this server, run <code>docker compose logs app</code> to see why.
      For setup steps, see “Going public” in <code>docs/OPS.md</code>.</p>
  </main>
</body>
</html>`

export async function payloadStartupResponse(
  check?: (payload: Payload) => Promise<void>,
): Promise<Response | undefined> {
  try {
    // Include config loading in the check. getPayload shares the initialized instance with
    // the page and API routes, and reruns onInit if an earlier initialization failed.
    const [{ getPayload }, { default: config }] = await Promise.all([
      import('payload'),
      import('@payload-config'),
    ])
    const payload = await getPayload({ config })
    await check?.(payload)
  } catch (error) {
    const message = error instanceof Error ? error.message : undefined
    const refusal = bootRefusalMessages.find((knownMessage) => knownMessage === message)
    console.error(refusal ?? 'Payload initialization failed')
    return new Response(unavailablePage(), {
      status: 503,
      headers: {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      },
    })
  }
}
