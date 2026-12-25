import type { LessonBundleVersion, LessonPlan } from '../payload-types'
import { newestAncestor } from './combine/ancestry'
import { formatCalendarDay } from './formatDate'
import { relId } from './relId'
import { compareVersionOrder } from './semver'

type Release = Partial<Pick<LessonBundleVersion, 'releaseFingerprint' | 'aresReleaseDate'>>
type LabelledVersion = Release & { id: number; semver?: string | null }
type ListedVersion = Pick<LessonBundleVersion, 'id' | 'semver' | 'createdAt'> &
  Partial<Pick<LessonBundleVersion, 'round'>> &
  Release

/** The ARES calendar date, when the upload supplied one. */
export function aresReleaseLabel(version: Release): string | null {
  if (!version.releaseFingerprint) return null
  const date = formatCalendarDay(version.aresReleaseDate)
  return date ? `ARES release ${date}` : null
}

export function releaseVersionLabel(version: LabelledVersion): string {
  return [version.semver ?? `v${version.id}`, aresReleaseLabel(version)].filter(Boolean).join(' · ')
}

const NOTICE_DURATION_MS = 30 * 24 * 60 * 60 * 1000

/** `listedVersions` contains the versions the reader can see under Versions & details. */
export function officialUpdateNotice(
  plan: Pick<
    LessonPlan,
    'officialChangedAt' | 'officialChangedFrom' | 'officialChangedBy' | 'officialChangeSource'
  >,
  official: Release | undefined,
  listedVersions: readonly Pick<LessonBundleVersion, 'id' | 'semver' | 'replacedAt'>[],
  now = Date.now(),
): { changedAt: string; uploaderId: number | null; previousSemver: string | null } | null {
  if (!plan.officialChangedAt || !official?.releaseFingerprint) return null
  const changedAtMs = Date.parse(plan.officialChangedAt)
  if (!Number.isFinite(changedAtMs) || now - changedAtMs >= NOTICE_DURATION_MS) return null
  // Older rows have no source. Keep the original inference for those rows.
  const fromUpload =
    plan.officialChangeSource == null
      ? plan.officialChangedBy == null
      : plan.officialChangeSource === 'upload'
  if (!fromUpload) return null
  const previousId = relId(plan.officialChangedFrom)
  return {
    changedAt: plan.officialChangedAt,
    uploaderId: relId(plan.officialChangedBy),
    previousSemver:
      listedVersions.find((v) => v.id === previousId && !v.replacedAt)?.semver ?? null,
  }
}

/**
 * A suggestion only: the caller's latest save, when the newest ARES release in its ancestry is older
 * than the current Official release. Returns what the prompt needs, or null.
 *
 * `releases` is where the ancestry's releases are looked up: by default the caller's readable list,
 * but the lesson page passes `findReleaseHistory`, which keeps the releases an upload replaced
 * (issue 770). Those are hidden from the caller, yet a teacher's saved version is based on one, and
 * this prompt is how Standard mode offers to bring their changes onto the new Official. Only the
 * caller's own version and the Official are returned, never the release itself.
 */
export function newerReleaseSuggestion(
  versions: readonly (ListedVersion & Pick<LessonBundleVersion, 'author' | 'lineage'>)[],
  official: ListedVersion | undefined,
  userId: number,
  releases: readonly ListedVersion[] = versions,
): { ownId: number; ownSemver: string; officialId: number } | null {
  if (!official?.releaseFingerprint) return null
  const own = newestAncestor(
    versions.filter((v) => relId(v.author) === userId && !v.releaseFingerprint),
  )
  if (!own) return null
  const base = newestAncestor(
    releases.filter((v) => v.releaseFingerprint && own.lineage?.includes(v.id)),
  )
  return base && compareVersionOrder(official, base) > 0
    ? { ownId: own.id, ownSemver: own.semver, officialId: official.id }
    : null
}
