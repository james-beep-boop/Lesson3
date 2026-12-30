/**
 * Artifact cache (SPEC §9) — a bounded on-disk cache of generated DOCX/PDF bytes.
 *
 * WHY: generation is *content-stable* — a given (bundle, version, document, kind)
 * always produces identical bytes (the same rule that lets §9 reference an artifact by a
 * stable, version-pinned URL). So once generated, the bytes can be served again for free,
 * skipping both the generator and the Gotenberg conversion. This defuses most of the
 * readiness-#1 DoS surface: repeat exports become a disk read, not CPU + sidecar work.
 *
 * SCOPE: deliberately NOT a Payload media/storage layer (SPEC §9 defers persistence and
 * warns against reintroducing one). It is a plain content-addressed file cache behind a
 * seam, so it can later be swapped for object storage without touching callers.
 *
 * KEY: callers build a stable key string from the cache-busting inputs; we hash it to a
 * safe filename. Immutable-version scopes include the generator-render version, so a deliberate
 * generator upgrade cannot serve bytes produced by the prior renderer.
 *
 * LOCATION: `ARTIFACT_CACHE_DIR` (on the Rock, a bind-mounted host dir under
 * `/srv/lesson3/out` so entries survive container `--rm`). Falls back to a local dir for
 * dev. EVICTION: oldest-first by mtime once total size exceeds `ARTIFACT_CACHE_MAX_BYTES`.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { positiveIntEnv } from '../lib/env'

const CACHE_DIR = process.env.ARTIFACT_CACHE_DIR || path.join(process.cwd(), '.artifact-cache')

// Fail fast on a malformed override rather than the old `Number(env) || default`, which would
// silently ignore a typo and keep the default (audit 2026-07-05, Codex #7).
// 8 GiB holds a full grade of prepared files (about 6.5 GB); see docs/OPS.md "Temporary document storage".
const MAX_BYTES = positiveIntEnv('ARTIFACT_CACHE_MAX_BYTES', 8 * 1024 * 1024 * 1024) // 8 GiB
const STALE_TMP_AGE_MS = 60 * 60 * 1000
let staleTempCleanup: Promise<void> | null = null

type CacheState = {
  pendingWrite: Promise<void>
  prewarmWrites: AsyncLocalStorage<Map<string, Buffer>>
  prewarmSkippedForCapacity: boolean
}
// Manage, downloads and the job runner can load separate Next.js server chunks in one process.
const stateKey = Symbol.for(`lesson3.artifactCache:${path.resolve(CACHE_DIR)}`)
const globals = globalThis as unknown as Record<symbol, CacheState | undefined>
const cacheState = (globals[stateKey] ??= {
  pendingWrite: Promise.resolve(),
  prewarmWrites: new AsyncLocalStorage(),
  prewarmSkippedForCapacity: false,
})

async function removeStaleTempFiles(): Promise<void> {
  const cutoff = Date.now() - STALE_TMP_AGE_MS
  const names = await fs.readdir(CACHE_DIR).catch(() => [])
  await Promise.all(
    names
      .filter((name) => name.endsWith('.tmp'))
      .map(async (name) => {
        const file = path.join(CACHE_DIR, name)
        try {
          const stat = await fs.stat(file)
          if (stat.mtimeMs < cutoff) await fs.unlink(file)
        } catch {
          // Best-effort startup hygiene: another writer/cleaner may have won the race.
        }
      }),
  )
}

/**
 * Build a stable cache key from its parts. Each part is coerced to a string and joined with
 * a delimiter that cannot appear inside the structured parts (scope, enums, filenames).
 *
 * `scope` is an opaque identity string chosen by the caller —
 * `render:<generatorVersion>:version:<id>` for an immutable snapshot. Keeping the cache key
 * generator-agnostic keeps storage mechanics separate from renderer identity.
 */
export function artifactKey(parts: {
  scope: string
  kind: 'docx' | 'pdf' | 'pptx' | 'zip'
  doc: string
}): string {
  return [parts.scope, parts.kind, parts.doc].join('::')
}

/** Map a key to its on-disk path (sha256 → hex filename; never path-derived from user input). */
function fileForKey(key: string): string {
  const hash = createHash('sha256').update(key).digest('hex')
  return path.join(CACHE_DIR, `${hash}.bin`)
}

/**
 * Cheap existence check (no read, no mtime touch) — for readiness polling that must not load bytes.
 *
 * ⚑ AN EMPTY FILE IS A MISS, here and in every reader below. No entry is ever empty (a document, a
 * manifest or a JSON cache entry always has bytes), but a power cut soon after a rename can leave the
 * name with 0 bytes: before `storeAtomically` synced the temp file, ext4 could commit the rename
 * before the data (Mark's v1.29 power-cut test, coordination #297). Treating it as missing makes the
 * next request build the file again, and that write replaces it.
 */
export async function hasArtifact(key: string): Promise<boolean> {
  try {
    return (await fs.stat(fileForKey(key))).size > 0
  } catch {
    return false
  }
}

/**
 * Changes whenever a prepared file is stored or removed, by the app or by hand: every entry is made by
 * a rename in this folder. Cheap, for a caller that keeps what it read here (issue 1326).
 */
export async function artifactFolderMark(): Promise<string> {
  try {
    return String((await fs.stat(CACHE_DIR, { bigint: true })).mtimeNs)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'no folder'
    throw err
  }
}

// Metadata and the file share one atomic cache entry: [length (u32 LE), metadata, file bytes].
// Only callers that write metadata under their cache key opt into decoding this header.
const METADATA_LENGTH_BYTES = 4

/** Return cached file bytes or null on a miss. A read also refreshes mtime (LRU touch). */
export async function getArtifact(key: string, withMetadata = false): Promise<Buffer | null> {
  const file = fileForKey(key)
  const contents = (bytes: Buffer) => {
    if (!withMetadata) return bytes
    const start = METADATA_LENGTH_BYTES + bytes.readUInt32LE()
    if (start >= bytes.length) throw new Error('Invalid artifact metadata length.')
    return bytes.subarray(start)
  }
  const staged = cacheState.prewarmWrites.getStore()?.get(file)
  if (staged) return contents(staged)
  try {
    const bytes = await fs.readFile(file)
    if (!bytes.length) return null // an empty file left by a power cut (see hasArtifact)
    // Touch mtime so frequently-read entries survive eviction (best-effort).
    const now = new Date()
    void fs.utimes(file, now, now).catch(() => {})
    return contents(bytes)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** Read only the metadata of a published artifact without refreshing its eviction time. */
export async function getArtifactMetadata(key: string): Promise<Buffer | null> {
  let file: FileHandle
  try {
    file = await fs.open(fileForKey(key), 'r')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  try {
    if ((await file.stat()).size === 0) return null // see hasArtifact
    const length = Buffer.alloc(METADATA_LENGTH_BYTES)
    const { bytesRead } = await file.read(length)
    if (bytesRead !== length.length) throw new Error('Incomplete artifact metadata header.')
    const size = length.readUInt32LE()
    if (METADATA_LENGTH_BYTES + size >= (await file.stat()).size) {
      throw new Error('Invalid artifact metadata length.')
    }
    const metadata = Buffer.alloc(size)
    if ((await file.read(metadata)).bytesRead !== size) {
      throw new Error('Incomplete artifact metadata.')
    }
    return metadata
  } finally {
    await file.close()
  }
}

/**
 * Open a cached artifact as a stream, for entries too large to read into memory (the lesson plan's
 * all-presentations ZIP). The open handle keeps the bytes readable even if eviction removes the
 * file meanwhile. Null on a miss. A read also refreshes mtime, like `getArtifact`.
 */
export async function openArtifact(
  key: string,
): Promise<{ stream: Readable; size: number } | null> {
  const file = fileForKey(key)
  let handle: FileHandle
  try {
    handle = await fs.open(file, 'r')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  try {
    const { size } = await handle.stat()
    if (size === 0) {
      await handle.close()
      return null // see hasArtifact
    }
    const now = new Date()
    void fs.utimes(file, now, now).catch(() => {})
    return { stream: handle.createReadStream(), size }
  } catch (err) {
    await handle.close()
    throw err
  }
}

/**
 * Store bytes under a key. Atomic (temp file + rename) so a concurrent reader never sees a
 * half-written artifact. Evicts oldest entries afterwards if over the size cap.
 */
export async function putArtifact(key: string, bytes: Buffer, metadata?: Buffer): Promise<void> {
  if (metadata) {
    const length = Buffer.alloc(METADATA_LENGTH_BYTES)
    length.writeUInt32LE(metadata.length)
    bytes = Buffer.concat([length, metadata, bytes])
  }
  const file = fileForKey(key)
  const staged = cacheState.prewarmWrites.getStore()
  if (staged) {
    staged.set(file, bytes)
    return
  }
  await storeAndEvict(file, (tmp) => fs.writeFile(tmp, bytes))
}

/** `putArtifact` for a stream: the bytes go to disk as they arrive, never all in memory. */
export async function putArtifactStream(key: string, source: Readable): Promise<void> {
  await storeAndEvict(fileForKey(key), (tmp) => pipeline(source, createWriteStream(tmp)))
}

/**
 * Thrown instead of storing an entry larger than the whole cache. Eviction would remove it again at
 * once (after first evicting everything else), so a caller would report it stored when it is gone.
 */
export class ArtifactTooLargeError extends Error {
  constructor(readonly size: number) {
    super(`A ${size}-byte artifact is larger than the ${MAX_BYTES}-byte artifact cache.`)
    this.name = 'ArtifactTooLargeError'
  }
}

async function withCacheWrite<T>(work: () => Promise<T>): Promise<T> {
  const pending = cacheState.pendingWrite.then(work)
  cacheState.pendingWrite = pending.then(
    () => {},
    () => {},
  )
  return pending
}

async function storeAndEvict(file: string, write: (tmp: string) => Promise<void>): Promise<void> {
  await storeAtomically(file, write, (tmp) =>
    withCacheWrite(async () => {
      await fs.rename(tmp, file)
      await evictIfNeeded()
    }),
  )
}

async function storeAtomically(
  file: string,
  write: (tmp: string) => Promise<void>,
  publish: (tmp: string) => Promise<void>,
): Promise<void> {
  await fs.mkdir(CACHE_DIR, { recursive: true })
  staleTempCleanup ??= removeStaleTempFiles()
  await staleTempCleanup
  // Per-WRITE unique temp (pid + uuid): two concurrent jobs producing the same key (duplicate
  // cold exports) must not share a temp path and clobber each other's write before rename.
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await write(tmp)
    // ⚑ SYNC BEFORE THE RENAME. Without it a power cut can keep the new name and lose the bytes, as
    // supportingFileStorage.ts already guards against. With it, after a cut the entry is either
    // complete or not there at all; a lost rename only means the file is made again.
    await syncFile(tmp)
    const { size } = await fs.stat(tmp)
    if (size > MAX_BYTES) throw new ArtifactTooLargeError(size)
    await publish(tmp)
    // ⚑ AND SYNC THE FOLDER AFTER IT. The rename lives in the folder, not the file: without this a
    // power cut can lose the new name although the job already counts the file as made (Mark's
    // v1.29.1 power-cut test, coordination #297). The bytes were safe; the entry was just missing.
    await syncFile(CACHE_DIR)
  } finally {
    // rename removes the temp on success; unlink closes interrupted-write leaks on failure.
    // Cleanup is best-effort so an unlink fault cannot mask the original write/rename failure.
    await fs.unlink(tmp).catch(() => {})
  }
}

/** fsync a written file or a folder. Linux allows it on a read-only handle. */
async function syncFile(file: string): Promise<void> {
  const handle = await fs.open(file, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** Remove one cached artifact. Missing entries are already clean. */
export async function deleteArtifact(key: string): Promise<void> {
  await fs.unlink(fileForKey(key)).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err
  })
}

/**
 * Run a cache operation best-effort: never fail the caller, but make the FIRST failure of each kind
 * visible.
 *
 * ⚑ WHY THIS EXISTS RATHER THAN `.catch(() => null)` AT EACH CALL SITE. Both HTML caches swallowed
 * every cache error silently, and the failure mode that hides is the expensive one: a permissions
 * fault, a full disk or an exhausted file-descriptor table makes every read miss AND every write
 * fail, so the process silently repeats full DOCX generation, Mammoth conversion, sanitization and
 * HTML diffing on every single request — with the cache reporting nothing at all. The system looks
 * healthy and merely runs at a fraction of its speed, which is the hardest kind of fault to find.
 *
 * ⚑ A MISS IS NOT A FAILURE and must not log. `getArtifact` already returns null for `ENOENT` — the
 * ordinary cold-cache case — and throws only for real faults, so only genuine faults reach here.
 * That distinction lives in `getArtifact`; do not reintroduce a catch that erases it.
 *
 * Logged ONCE per operation kind. A broken cache fails on every request, so an unbounded log would
 * bury the signal it exists to raise; the guard set is bounded to two entries by construction and
 * cannot grow into a leak the way an error-keyed set would.
 */
type CacheOperation = 'read' | 'write'
const warnedCacheOperations = new Set<CacheOperation>()

export async function bestEffortArtifact<T>(
  logger: { warn: (obj: unknown, msg: string) => void },
  operation: CacheOperation,
  work: () => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await work()
  } catch (err) {
    if (!warnedCacheOperations.has(operation)) {
      warnedCacheOperations.add(operation)
      logger.warn(
        { err, operation, cacheDir: CACHE_DIR },
        'Artifact cache unavailable — falling back to uncached generation. This is a PERFORMANCE fault, not a correctness one: responses stay correct while every request repeats the full render. Check the cache directory’s existence, permissions and free space.',
      )
    }
    return fallback
  }
}

/** Test seam: forget which operations have already warned, so a spec can assert the once-only rule. */
export function resetArtifactCacheWarnings(): void {
  warnedCacheOperations.clear()
}

async function cacheEntries() {
  const names = await fs.readdir(CACHE_DIR)
  const stats = await Promise.all(
    names
      .filter((n) => n.endsWith('.bin'))
      .map(async (n) => {
        const p = path.join(CACHE_DIR, n)
        try {
          const s = await fs.stat(p)
          return { p, size: s.size, mtime: s.mtimeMs }
        } catch {
          return null
        }
      }),
  )
  return stats.filter((s) => s !== null)
}

/** Delete oldest-by-mtime files until total size is back under the cap. Best-effort. */
async function evictIfNeeded(): Promise<void> {
  const entries = await cacheEntries().catch(() => [])
  let total = entries.reduce((sum, e) => sum + e.size, 0)
  if (total <= MAX_BYTES) return
  entries.sort((a, b) => a.mtime - b.mtime) // oldest first
  for (const e of entries) {
    if (total <= MAX_BYTES) break
    try {
      await fs.unlink(e.p)
      total -= e.size
    } catch {
      // raced with another evictor / reader; skip
    }
  }
}

/** Holds the render versions the cached `.bin` entries were made with. Not `.bin`, so never evicted. */
const RENDER_STAMP_FILE = path.join(CACHE_DIR, 'render-versions.stamp')
const DECK_PREWARM_STAMP_FILE = path.join(CACHE_DIR, 'deck-prewarm-queued.stamp')

function readStamp(file: string): Promise<string | null> {
  return fs.readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null
    throw err
  })
}

export async function deckPrewarmQueuedForRender(stamp: string): Promise<boolean> {
  return (await readStamp(DECK_PREWARM_STAMP_FILE)) === stamp
}

/** Call only once every presentation job is stored. A lost stamp is safe to retry. */
export async function markDeckPrewarmQueuedForRender(stamp: string): Promise<void> {
  await fs.writeFile(DECK_PREWARM_STAMP_FILE, stamp)
}

/**
 * Empty the cache's top-level `.bin` entries when `stamp` (the current render versions) differs from
 * the stamp on disk, or there is none; then write `stamp`. Returns whether it emptied the cache.
 *
 * WHY (issue 1054): a render-version bump makes every older entry unreachable, but background
 * preparation never evicts (issue 677), so dead entries kept the cache full and new plans unprepared.
 * Subfolders such as `supporting-files/` are left alone. A failed delete throws before the stamp is
 * written, so the next start tries again.
 */
export async function clearArtifactsForNewRender(stamp: string): Promise<boolean> {
  await fs.mkdir(CACHE_DIR, { recursive: true })
  if ((await readStamp(RENDER_STAMP_FILE)) === stamp) return false
  await withCacheWrite(async () => {
    // Invalidate completion first, even if this clear happens to reuse a previous render version.
    await fs.rm(DECK_PREWARM_STAMP_FILE, { force: true })
    const entries = await fs.readdir(CACHE_DIR, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.bin')) continue
      await fs.unlink(path.join(CACHE_DIR, entry.name)).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err
      })
    }
    await fs.writeFile(RENDER_STAMP_FILE, stamp)
  })
  return true
}

/** Uses the same on-disk entries and ceiling as eviction. */
export async function artifactCacheUsage(): Promise<{ usedBytes: number; maxBytes: number }> {
  const entries = await cacheEntries()
  return { usedBytes: entries.reduce((total, entry) => total + entry.size, 0), maxBytes: MAX_BYTES }
}

/**
 * Estimate room before rendering, then admit the whole set of outputs using their actual sizes.
 * Staging lets the deck's PDF reuse its PowerPoint and keeps a lesson export's files together with
 * its manifest. Check and publish under the same lock as download writes, without running eviction.
 */
export async function prewarmArtifacts(estimatedBytes: number, render: () => Promise<void>) {
  const skip = () => {
    cacheState.prewarmSkippedForCapacity = true
    return false
  }
  await fs.mkdir(CACHE_DIR, { recursive: true })
  const { usedBytes, maxBytes } = await artifactCacheUsage()
  if (usedBytes + Math.min(estimatedBytes, maxBytes) > maxBytes) return skip()

  const staged = new Map<string, Buffer>()
  await cacheState.prewarmWrites.run(staged, render)
  if (!staged.size) return true

  return withCacheWrite(async () => {
    const entries = await cacheEntries()
    // Count only the new bytes for keys this batch replaces, such as an unreadable manifest.
    const kept = entries.reduce((total, entry) => total + (staged.has(entry.p) ? 0 : entry.size), 0)
    const needed = [...staged.values()].reduce((total, bytes) => total + bytes.length, 0)
    if (kept + needed > maxBytes) return skip()

    for (const [file, bytes] of staged) {
      await storeAtomically(
        file,
        (tmp) => fs.writeFile(tmp, bytes),
        (tmp) => fs.rename(tmp, file),
      )
    }
    return true
  })
}

export function hasPrewarmSkippedForCapacity(): boolean {
  return cacheState.prewarmSkippedForCapacity
}
