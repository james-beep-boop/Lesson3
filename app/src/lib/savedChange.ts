/**
 * What a saved version changed (issue 1295): the numbers of the changed parts (a presentation's slides)
 * and the release it is based on. The save, the backfill of older versions and the save box all use
 * this, so they cannot disagree. No server imports: the save box runs it in the browser. A lesson
 * plan's parts are in `planChange.ts`.
 */
import type { PayloadRequest } from 'payload'

import { canonicalJson } from './canonicalJson'
import { ancestorKey, isReleaseFingerprint } from './identity/ancestorKey'
import { relId } from './relId'
import type { VersionSeries } from './versionSeries'

/**
 * A part without its row ids and without what is empty. A form, a stored row and a fresh copy write
 * "nothing" in different ways: null, '', false, no key, no rows, or 0 for a list without rows.
 */
function contentOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.length ? value.map((row) => contentOf(row) ?? null) : null
  if (value && typeof value === 'object') {
    const kept = Object.entries(value).flatMap(([key, child]) => {
      const content = key === 'id' ? null : contentOf(child)
      return content == null ? [] : [[key, content] as const]
    })
    return kept.length ? Object.fromEntries(kept) : null
  }
  return value === '' || value === false || value === 0 || value === undefined ? null : value
}

/** Whether two parts have different content. */
export const differs = (before: unknown, after: unknown): boolean =>
  canonicalJson(contentOf(before)) !== canonicalJson(contentOf(after))

/**
 * The 1-based places of the parts that differ, or null when the lists have different lengths: then a
 * place in one is not the same part in the other. No one can add, remove or move a slide in the editor.
 */
export function changedParts(before: unknown, after: unknown): number[] | null {
  const [old, now] = [before, after].map((parts) => (Array.isArray(parts) ? parts : []))
  if (old!.length !== now!.length) return null
  return now!.flatMap((part, index) => (differs(old![index], part) ? [index + 1] : []))
}

/** The fields {@link findReleaseBase} reads from a version. */
export interface VersionLink {
  id: number
  uid?: string | null
  releaseFingerprint?: string | null
  sourceVersion?: unknown
  lineageKeys?: string[] | null
  releaseBase?: number | null
}

/**
 * The worldwide key of the imported version an edit descends from, out of its `lineageKeys` (oldest
 * first; `lib/identity/ancestorKey.ts`). These stay when an ancestor is deleted. The newest release
 * fingerprint is the nearest import. An import from before fingerprints has none, but it always
 * started its presentation, so it is the first ancestor.
 */
export const releaseKeyOf = (lineageKeys: string[] | null | undefined): string | null =>
  lineageKeys?.filter(isReleaseFingerprint).at(-1) ?? lineageKeys?.[0] ?? null

/**
 * The imported version that `source`, the version being saved from, is or descends from. `read` gets
 * a version by id, or null when it is gone. `readSeries` gets every version of the same document, by id.
 *
 * An edited version already knows its release, so the walk back is only for versions from before this
 * was recorded. Deleting a version clears the link to it, so where the walk stops short, the stored
 * keys name the release. When that import is gone too, the oldest version left that was based on it
 * stands for it: its edits still count together, and never with another release's.
 */
export async function findReleaseBase<T extends VersionLink>(
  source: T,
  isImported: (version: T) => boolean,
  read: (id: number) => Promise<T | null>,
  readSeries: () => Promise<T[]>,
): Promise<number> {
  const seen = new Set<number>()
  for (let at = source; ;) {
    if (isImported(at)) return at.id
    if (at.releaseBase != null) return at.releaseBase
    seen.add(at.id)
    const parentId = relId(at.sourceVersion)
    const parent = parentId == null || seen.has(parentId) ? null : await read(parentId)
    if (parent) {
      at = parent
      continue
    }
    const key = releaseKeyOf(at.lineageKeys)
    if (key === null) return at.id
    const series = await readSeries()
    const release = series.find((version) => isImported(version) && ancestorKey(version) === key)
    if (release) return release.id
    const oldest = series.find((version) => releaseKeyOf(version.lineageKeys) === key)
    return oldest?.releaseBase ?? oldest?.id ?? at.id
  }
}

const LINK_FIELDS = {
  uid: true,
  releaseFingerprint: true,
  author: true,
  semver: true,
  sourceVersion: true,
  lineageKeys: true,
  releaseBase: true,
} as const

/** {@link findReleaseBase}'s `read` and `readSeries` for a save, in the save's own transaction. */
export function readLinks<T extends VersionLink>(
  req: PayloadRequest,
  series: VersionSeries,
  source: Record<string, unknown>,
): [(id: number) => Promise<T | null>, () => Promise<T[]>] {
  const options = { depth: 0, select: LINK_FIELDS, overrideAccess: true, req } as const
  return [
    async (id) =>
      (await req.payload.findByID({
        collection: series.versions,
        id,
        disableErrors: true,
        ...options,
      })) as unknown as T | null,
    async () =>
      (
        await req.payload.find({
          collection: series.versions,
          where: { [series.parentKey]: { equals: relId(source[series.parentKey]) } },
          sort: 'id',
          pagination: false,
          ...options,
        })
      ).docs as unknown as T[],
  ]
}
