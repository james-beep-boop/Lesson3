import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

import { SERVER_ACTION_BODY_LIMIT } from './src/lib/serverActionBodyLimit'
import { isHttpsServerUrl } from './src/lib/publicPosture'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)

const nextConfig: NextConfig = {
  // Required by the generated Dockerfile (copies .next/standalone).
  output: 'standalone',
  // Next strips the router prefetch header during proxy normalization. The proxy needs it to
  // skip nonce generation for prefetches after checking for a copied school.
  skipProxyUrlNormalize: true,
  // Next's tracer follows sharp's native addon but can omit the separately packaged libvips
  // shared library. Without this include, an ARM64 Alpine image builds successfully and then
  // crashes at runtime with ERR_DLOPEN_FAILED. The wildcard keeps the rule architecture-neutral.
  outputFileTracingIncludes: {
    '/*': [
      './node_modules/@img/sharp-libvips-linuxmusl-*/lib/libvips-cpp.so.*',
      // The vendored attribution.js reads this file at render time through a computed path
      // (<its dir>/../../config/attribution.yaml), which the tracer may not follow. Without it a
      // production image builds, boots, and then fails the first DOCX export with ENOENT.
      './src/generator/config/attribution.yaml',
      // The startup page and the content preview read their colours from it (src/lib/appToken.ts).
      './src/app/app-tokens.scss',
    ],
    '/api/*': [
      // Both builders run in child Node processes. Include their CommonJS scope, all the vendored
      // code and runtime assets (including print_figures and the approved SVG/PNG pairs), and the
      // packages they require. The aids builder needs the loose docx files even when the app's own
      // import is bundled.
      './src/decks/vendor/package.json',
      './node_modules/docx/package.json',
      './node_modules/docx/dist/index*.cjs',
      './src/decks/runner/buildDeck.ts',
      './src/decks/runner/buildAids.ts',
      './src/decks/figureGuards.ts',
      './src/decks/vendor/{config,data,generators}/**/*',
      // The slide builder's text measurement reads harfbuzzjs/hb.wasm with require.resolve.
      './node_modules/harfbuzzjs/**/*',
      ...[
        'argparse',
        'core-util-is',
        'image-size',
        'immediate',
        'inherits',
        'js-yaml',
        'jszip',
        'lie',
        'pako',
        'pptxgenjs',
        'process-nextick-args',
        'readable-stream',
        'safe-buffer',
        'setimmediate',
        'string_decoder',
        'util-deprecate',
      ].map((name) => `./node_modules/${name}/**/*`),
    ],
  },
  // ⚑ Raises the Server Action body ceiling from Next's 1 MiB default. This fixes a PRE-EXISTING
  // editor defect — typing one character into a large lesson plan 500s, because Payload posts the
  // whole form state through a Server Action — and it is a deliberate production-posture change,
  // since it applies to every Server Action in the app. The measurement, both candidate values and
  // why the larger won are in `src/lib/serverActionBodyLimit.ts`, which is the authority; the number
  // is derived from the document ceiling the save path already accepts, not from today's corpus.
  experimental: {
    serverActions: { bodySizeLimit: SERVER_ACTION_BODY_LIMIT },
  },
  // One login/bootstrap form (SPEC §2): send Payload's admin login AND its stock first-user screen
  // to the frontend /login. The latter matters on an offline install: technicians familiar with
  // Payload otherwise bypass Lesson3's explicit setup entry point and may conclude email is still
  // required. A static config redirect fires before the /admin routes resolve, so it cannot 404 and
  // needs no proxy.
  //
  // Manage is the frontend page `/manage` (issue 1116). Payload's own home, `/admin`, was its address
  // until then, so old links land there; Next passes their query on (`?open=users`). Payload's raw
  // account page has nothing for our users, so it goes to the catalogue. Each source matches ONLY its
  // exact path, so the editors under `/admin/collections/…` are unaffected.
  //
  // `/lessons` is an alias for the nav label: the catalogue is `/`, but users type the label as a path.
  // Temporary (307) on purpose, so nothing is permanently cached.
  async redirects() {
    return [
      {
        source: '/admin/login',
        missing: [{ type: 'query', key: 'redirect' }],
        destination: '/login?next=/manage',
        permanent: false,
      },
      { source: '/admin/login', destination: '/login', permanent: false },
      { source: '/admin/create-first-user', destination: '/login', permanent: false },
      { source: '/lessons', destination: '/', permanent: false },
      { source: '/admin', destination: '/manage', permanent: false },
      { source: '/admin/account', destination: '/', permanent: false },
    ]
  },
  // Baseline non-CSP security headers (hardening backlog #3) on every route. The CSP moved to
  // src/proxy.ts (Phase 5 A3): a strict `default-src`/`script-src` policy needs a per-request
  // nonce, which static headers() rules can't mint. The proxy skips the Payload REST routes,
  // so the preview endpoint's own strict `default-src 'none'` Response CSP still
  // reaches the client uncontested (the old negative-lookahead CSP rule here is superseded —
  // history: a next.config CSP OVERRIDES a route handler's Response CSP, verified 2026-06-28).
  async headers() {
    const baseline = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-DNS-Prefetch-Control', value: 'off' },
      // ⚑ ADDED 2026-08-19 from an external audit — the one finding of four in this area that was not
      // already covered by the four lines above it (the reviewer read `middleware.ts` alone and
      // reported all four as missing; the CSP lives there only because it needs a per-request nonce).
      //
      // Denies the three powerful features outright, because this app uses none of them: there is no
      // map, no recorder, no video call. An empty allowlist `()` is a denial for the document AND every
      // iframe in it, so it also covers the Gotenberg-rendered preview surface. Named explicitly rather
      // than relying on `*=()`-style wildcards, which are not portable across browsers.
      { key: 'Permissions-Policy', value: 'geolocation=(), microphone=(), camera=()' },
      ...(isHttpsServerUrl(process.env.SERVER_URL)
        ? [
            {
              key: 'Strict-Transport-Security',
              value: 'max-age=31536000; includeSubDomains',
            },
          ]
        : []),
    ]
    return [{ source: '/:path*', headers: baseline }]
  },
  webpack: (webpackConfig) => {
    webpackConfig.resolve.extensionAlias = {
      '.cjs': ['.cts', '.cjs'],
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.mjs'],
    }

    return webpackConfig
  },
  turbopack: {
    root: path.resolve(dirname),
    // The vendored typed_drawing.js joins this path from `__dirname`, which Turbopack reads as `/ROOT/…`
    // and cannot find, so the build stops. Point it at the real file.
    resolveAlias: {
      '/ROOT/src/generator/config/typed_drawings.json':
        './src/generator/config/typed_drawings.json',
    },
  },
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
