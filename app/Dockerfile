# To use this Dockerfile, you have to set `output: 'standalone'` in your next.config.ts file.
# From https://github.com/vercel/next.js/blob/canary/examples/with-docker/Dockerfile

# Both Node stages (here and `e2e` below) pin the exact patch AND the multi-architecture INDEX digest
# (amd64 for CI and USB installs, arm64 for the Rock/Macs), the way Postgres and Gotenberg already are,
# so a rebuilt tag upstream cannot change the runtime under an unchanged Dockerfile. To re-pin:
#   docker buildx imagetools inspect node:<version>-alpine     → the index "Digest:" line, not a platform's
#   docker buildx imagetools inspect node:<version>-bookworm
# Resolved 2026-12-10: Node 24.24.0 on Alpine / Debian bookworm.
FROM node:24.24.0-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS base

# The deck builder measures text using Carlito from this system font directory.
COPY src/decks/vendor/fonts/carlito/ /usr/share/fonts/truetype/crosextra/

# Install dependencies only when needed
FROM base AS deps
# Check https://github.com/nodejs/docker-node/tree/b4117f9333da4138b03a546ec926ef50a31506c3#nodealpine to understand why libc6-compat might be needed.
RUN apk add --no-cache libc6-compat
WORKDIR /app

# Install dependencies based on the preferred package manager.
# .npmrc carries `legacy-peer-deps=true` (Payload 3 / React 19 / Next 16 peer conflicts);
# it MUST be present so `npm ci` resolves the same tree the lockfile was authored with —
# otherwise npm ci runs strict-peer and rejects the lock ("Missing yjs/monaco/... from lock file").
COPY package.json package-lock.json* .npmrc* yarn.lock* pnpm-lock.yaml* ./
# `postinstall` patches Payload's pre-built admin bundle (scripts/patch-payload-ui.mjs; typing speed,
# docs/archive/PLAN-editing-typing-speed-2026-10-23.md §4.4), so the script must be here before `npm ci`.
# It fails the install if the bundle's shape moved. `builder` and `runner` inherit the patched tree.
COPY scripts/patch-payload-ui.mjs ./scripts/
RUN \
  if [ -f yarn.lock ]; then yarn --frozen-lockfile; \
  elif [ -f package-lock.json ]; then npm ci; \
  elif [ -f pnpm-lock.yaml ]; then corepack enable pnpm && pnpm i --frozen-lockfile; \
  else echo "Lockfile not found." && exit 1; \
  fi


# Rebuild the source code only when needed
# Browser-test runner for CI `test:e2e`. Deliberately NOT `base` (node:24-alpine) — Playwright needs
# glibc — and deliberately NOT `mcr.microsoft.com/playwright`, whose Node patch moves with the
# Playwright image. CI must reproduce the exact runtime we actually ship. `.npmrc` is copied for
# the same legacy-peer-deps reason as `deps` above. npm ci AND the chromium download happen at
# BUILD time so the test step doesn't redo them on every run, matching how `deps` front-loads
# installs for the other test steps.
FROM node:24.24.0-bookworm@sha256:2eff7bfe375e165896a9398f15ec98647a1882909c9fb31fca16dd3e1dfe3624 AS e2e
WORKDIR /app
COPY package.json package-lock.json* .npmrc* ./
# Same `postinstall` patch as `deps` above.
COPY scripts/patch-payload-ui.mjs ./scripts/
RUN npm ci --include=dev
RUN npx playwright install --with-deps chromium
# Inspect printed sheets and scan their QR codes in the browser suite.
RUN apt-get update \
  && apt-get install -y --no-install-recommends poppler-utils zbar-tools \
  && rm -rf /var/lib/apt/lists/*

FROM base AS builder
# The supported lesson import runs in this image, so it needs the release tag too.
ARG APP_RELEASE_VERSION
ENV APP_RELEASE_VERSION=$APP_RELEASE_VERSION
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Next.js collects completely anonymous telemetry data about general usage.
# Learn more here: https://nextjs.org/telemetry
# Uncomment the following line in case you want to disable telemetry during the build.
# ENV NEXT_TELEMETRY_DISABLED 1

RUN \
  if [ -f yarn.lock ]; then yarn run build; \
  elif [ -f package-lock.json ]; then npm run build; \
  elif [ -f pnpm-lock.yaml ]; then corepack enable pnpm && pnpm run build; \
  else echo "Lockfile not found." && exit 1; \
  fi

# Production image, copy all the files and run next
FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ARG APP_RELEASE_VERSION
ENV APP_RELEASE_VERSION=$APP_RELEASE_VERSION
# Uncomment the following line in case you want to disable telemetry during runtime.
# ENV NEXT_TELEMETRY_DISABLED 1

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

# Remove this line if you do not have this folder
COPY --from=builder /app/public ./public

# Set the correct permission for prerender cache
RUN mkdir .next
RUN chown nextjs:nodejs .next

# Automatically leverage output traces to reduce image size
# https://nextjs.org/docs/advanced-features/output-file-tracing
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# The standalone trace contains executable application and vendored generator code but does not
# retain source-adjacent license files. Ship the MIT notices explicitly with the distributed image.
COPY --from=builder --chown=nextjs:nodejs /app/LICENSE ./LICENSE
COPY --from=builder --chown=nextjs:nodejs /app/src/generator/vendor/LICENSE ./THIRD_PARTY_LICENSES/cbe-generation-system-MIT.txt
COPY --from=builder --chown=nextjs:nodejs /app/src/decks/vendor/LICENSE ./THIRD_PARTY_LICENSES/cbe-deck-builder-MIT.txt
# Prove the final standalone trace contains sharp's native addon and libvips. This caught a real
# ARM64 failure where the full deps image worked but the production image could not start.
RUN node --input-type=module -e "const { default: sharp } = await import('sharp'); await sharp({ create: { width: 1, height: 1, channels: 4, background: '#00000000' } }).png().toBuffer()"
# The vendored generator (including js-yaml) is BUNDLED into the server chunks, so the loose copies of
# vendor/lib/*.js in this image are never what runs — requiring them here would fail for a reason that
# does not matter in production. What does matter: the attribution config is read from disk at render
# time and must have been traced into the image. This only proves the file shipped; the proof that the
# running app FINDS it and renders attribution is tests/http/teacherKey.http.spec.ts (CI test:http runs
# against this image), because the bundled code builds its path from a build-time placeholder.
RUN test -s src/generator/config/attribution.yaml && grep -q '^license:' src/generator/config/attribution.yaml
# Check both builders' code and runtime assets against the manifest after copying the trace.
# Mount the source manifest for this check without adding it to the final image.
RUN --mount=type=bind,from=builder,source=/app/src/decks/vendor,target=/tmp/deck-vendor \
    set -o pipefail; cd src/decks/vendor && test -s package.json && \
    sed -nE '/^[0-9a-f]{64}  \.\/(config|data|generators)\//p' /tmp/deck-vendor/PROVENANCE.md | sha256sum -c -s
RUN mkdir -p /var/cache/lesson3 && chown nextjs:nogroup /var/cache/lesson3
USER nextjs

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# server.js is created by next build from the standalone output
# https://nextjs.org/docs/pages/api-reference/next-config-js/output
COPY --from=builder --chown=nextjs:nodejs /app/scripts/login-client.mjs ./scripts/login-client.mjs
CMD ["node", "--import", "./scripts/login-client.mjs", "server.js"]
