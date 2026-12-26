/**
 * Cached content-HTML sections for an immutable lesson-plan VERSION (SPEC §5 content-preview tier;
 * audit 2026-07-04 Phase 3 scale prep).
 *
 * WHY: the lesson detail page (`app/(frontend)/lessons/[id]`) and the GET `/preview` endpoint both
 * render a saved version by running the full generator (up to 3 `Packer.toBuffer` DOCX builds) →
 * mammoth DOCX→HTML → DOMPurify, on EVERY request — seconds of CPU on the Rock's 2-CPU budget, on
 * the most-trafficked path. A version is IMMUTABLE, so its rendered sections never change: cache
 * the sanitized `PreviewSection[]` by version id and every later view is a disk read. This is the
 * same content-stability property the DOCX/PDF artifact cache already exploits; it reuses that
 * cache's store (dir, LRU eviction, size cap), so HTML entries — a few KB each — just age out.
 *
 * SCOPE: SAVED versions only. The POST `/preview` (unsaved working-copy) path must NEVER be cached
 * — it renders caller-submitted, unpersisted content — so it keeps calling `renderBundlePreview`
 * directly.
 *
 * INVALIDATION: none by version (immutable + serial ids are never reused). An upload can give a saved
 * version its lesson IDs, which add notes to its text, so they are part of the key
 * (`versionContentId`). The other thing that CAN change the output for a fixed version is OUR render code (a mammoth bump, a sanitizer-allowlist
 * change, a generator tweak). {@link HTML_RENDER_CACHE_VERSION} is baked into the key for exactly
 * that: bump it in the SAME commit as any render-logic change and every stale HTML entry is
 * bypassed (old entries then age out via LRU). The warmLessonPlans job rebuilds Official pages
 * after boot.
 */
import type { Payload } from 'payload'

import { readCacheKeyIds } from '../lib/readBundle'
import type { LessonBundleVersion } from '../payload-types'
import { bestEffortArtifact, getArtifact, prewarmArtifacts, putArtifact } from './artifactCache'
import { versionContentId } from './exportArtifacts'
import { generateForVersion } from './generateForVersion'
import type { GeneratedDocx } from './index'
import { docxToSections, type PreviewSection } from './previewBundle'
import { GENERATOR_RENDER_VERSION } from './renderVersion'
import { decodeCachedJson, isStringRecord } from './cacheCodecs'

/** The HTML preview/compare cache-buster. Now DERIVED from `GENERATOR_RENDER_VERSION` (the single
 *  render-version knob — bump THAT for any generator / mammoth / sanitizer output change) rather than
 *  carrying its own number. Exported because the compare-diff cache (htmlDiffCache.ts) derives from
 *  this render output, so the same bump must invalidate its entries too. */
export const HTML_RENDER_CACHE_VERSION = GENERATOR_RENDER_VERSION

const keyFor = (contentId: string): string =>
  `html-sections::v${HTML_RENDER_CACHE_VERSION}::version:${contentId}`

/** `versionContentId` of the version as it is now, for the keys of its page and its comparisons. */
export const readVersionContentId = async (
  payload: Payload,
  versionId: number | string,
): Promise<string> => versionContentId(versionId, await readCacheKeyIds(payload, versionId))

/**
 * Single-flight coalescing map: concurrent cache MISSES for the same key (a cold start after a
 * HTML_RENDER_CACHE_VERSION bump, or several teachers opening a freshly-published version at once —
 * the exact CPU bursts this cache exists to prevent) would otherwise each run the full generate +
 * render. Coalesce them onto one in-flight render per key; the rest await its result. In-process
 * (fine on the single Rock box; a future multi-instance host still gets per-instance coalescing).
 */
const inFlight = new Map<string, Promise<PreviewSection[]>>()

const isPreviewSections = (value: unknown): value is PreviewSection[] =>
  Array.isArray(value) && value.every((section) => isStringRecord(section, ['label', 'html']))

/** Read a saved page without rendering. A corrupt entry is a miss. */
export async function readCachedVersionSections(
  payload: Payload,
  versionId: number | string,
): Promise<PreviewSection[] | null> {
  return readSections(payload, keyFor(await readVersionContentId(payload, versionId)))
}

async function readSections(payload: Payload, key: string): Promise<PreviewSection[] | null> {
  const cached = await bestEffortArtifact(payload.logger, 'read', () => getArtifact(key), null)
  return cached ? decodeCachedJson(cached, isPreviewSections) : null
}

/** Warm a saved page using the Word buffers an export made from `snapshot`. Cache and conversion errors are best effort. */
export async function cacheVersionSectionsFromDocx(
  payload: Payload,
  snapshot: LessonBundleVersion,
  generated: GeneratedDocx,
): Promise<void> {
  const key = keyFor(versionContentId(snapshot.id, snapshot.meta))
  if (await readSections(payload, key)) return
  await bestEffortArtifact(
    payload.logger,
    'write',
    () => renderAndStoreSections(payload, key, async () => generated, true),
    undefined,
  )
}

/**
 * Return the sanitized content-HTML sections for a saved version, from cache when present, else
 * generate + render + cache. `generateForVersion` fetches the version with overrideAccess — a
 * TRUSTED SYSTEM read, NOT an authorization boundary: the caller MUST have already enforced the
 * requester's READ access to this version (the lesson page loads it access-gated; the GET preview
 * endpoint runs `findReadableVersion` first). A cache failure never breaks the render — the bytes
 * were produced either way — but it is no longer SILENT: `bestEffortArtifact` logs the first read
 * failure and the first write failure, because a cache that is broken rather than cold makes every
 * request repeat the full generate + convert + sanitize while the system still looks healthy.
 */
export async function renderVersionSectionsCached(
  payload: Payload,
  versionId: number | string,
): Promise<PreviewSection[]> {
  const key = keyFor(await readVersionContentId(payload, versionId))
  return (
    (await readSections(payload, key)) ??
    renderAndStoreSections(payload, key, () => generateForVersion(payload, versionId))
  )
}

async function renderAndStoreSections(
  payload: Payload,
  key: string,
  generate: () => Promise<GeneratedDocx>,
  prewarm = false,
): Promise<PreviewSection[]> {
  // Miss (or corrupt): coalesce concurrent renders of this key onto one in-flight promise.
  const existing = inFlight.get(key)
  if (existing) return existing

  const render = (async (): Promise<PreviewSection[]> => {
    const sections = await docxToSections(await generate())
    const write = () => putArtifact(key, Buffer.from(JSON.stringify(sections)))
    await bestEffortArtifact(
      payload.logger,
      'write',
      async () => {
        // Admit the optional HTML separately so it cannot evict any of the export's files.
        if (prewarm) await prewarmArtifacts(0, write)
        else await write()
      },
      undefined,
    )
    return sections
  })()
  inFlight.set(key, render)
  try {
    return await render
  } finally {
    // Clear on settle (success OR failure) so a failed render doesn't pin a rejected promise —
    // the next request retries against the (still-empty) cache.
    inFlight.delete(key)
  }
}
