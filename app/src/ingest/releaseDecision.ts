import { canonicalJson } from '../lib/canonicalJson'
import { compareVersionOrder } from '../lib/semver'
import { sha256, type AresRelease } from './lessonManifest'
import type { AresPlanIdentity } from './planIdentity'
import type { previewLessonRetirements } from './lessonRetirements'
import type { previewRenumberedAttachments } from './renumberAttachments'

export type PlanUpdate = 'replace' | 'add-version'

export const isPlanUpdate = (value: unknown): value is PlanUpdate =>
  value === 'replace' || value === 'add-version'

export type ReleaseVersion = {
  id: number
  semver: string
  /** Issue 770: a replaced plan's versions are ordered by round first. Missing is round 1. */
  round?: number | null
  releaseFingerprint?: string | null
  aresReleaseId?: string | null
  aresReleaseDate?: string | null
  aresIdentityReleaseId?: string | null
  aresIdentityReleaseDate?: string | null
  replacedAt?: string | null
}
export type ReleaseDecision = {
  action: 'new' | 'alreadyHere' | 'olderNotImported' | 'replacedNotImported' | 'conflict'
  version?: ReleaseVersion
  olderContent?: ReleaseVersion
  newestDate?: string
}
/** Identity before age: a reused id can never be disguised as an older release. */
export function decideRelease(
  history: ReleaseVersion[],
  fingerprint: string,
  release?: AresRelease,
): ReleaseDecision {
  const releases = history
    .filter((v) => v.releaseFingerprint)
    .sort((a, b) => compareVersionOrder(b, a))
  const sameId = release
    ? releases.filter(
        (v) => v.aresReleaseId === release.id || v.aresIdentityReleaseId === release.id,
      )
    : []
  const conflict = sameId.find((v) => v.releaseFingerprint !== fingerprint)
  if (conflict) return { action: 'conflict', version: conflict }
  // Every release with this ID has this content now. The current plan and one it replaced can hold the
  // same content (issue 1177: document IDs no longer tell them apart), so look at the current plan
  // first. A file is the replaced plan when it names that release, or when only that plan matches.
  const named = sameId.find((v) => !v.replacedAt)
  if (named) return { action: 'alreadyHere', version: named }
  const matches = releases.filter((v) => v.releaseFingerprint === fingerprint)
  const replaced = sameId[0] ?? (matches.every((v) => v.replacedAt) ? matches[0] : undefined)
  if (replaced) return { action: 'replacedNotImported', version: replaced }
  if (release) {
    const newestDated = releases
      .map((version) => ({
        version,
        date: [version.aresReleaseDate ?? '', version.aresIdentityReleaseDate ?? ''].sort()[1],
      }))
      .sort((a, b) => b.date.localeCompare(a.date))[0]
    if (newestDated && release.date < newestDated.date)
      return {
        action: 'olderNotImported',
        version: newestDated.version,
        newestDate: newestDated.date,
      }
  } else {
    if (releases[0]?.releaseFingerprint === fingerprint)
      return { action: 'alreadyHere', version: releases[0] }
    const olderContent = releases.slice(1).find((v) => v.releaseFingerprint === fingerprint)
    if (olderContent) return { action: 'new', olderContent }
  }
  return { action: 'new' }
}
export type OfficialPreview = {
  file: string
  plan: number
  title: string
  currentOfficial: number | null
  incomingSemver: string
  previousSemver: string | null
  savedVersions?: number
  release: AresRelease | null
  fingerprint: string
  decision: ReleaseDecision['action']
  willMove: boolean
  reason: string
  olderContent: string | null
  identity?: AresPlanIdentity
  adoption?: { id: number; semver: string; release?: AresRelease }
  /** The saved release this file only adds document IDs to. */
  documentIds?: { id: number; semver: string }
  retirement?: Awaited<ReturnType<typeof previewLessonRetirements>>
  renumbering?: Awaited<ReturnType<typeof previewRenumberedAttachments>>
}
export const officialDecision = (
  official: ReleaseVersion | undefined,
): { willMove: boolean; reason: string } =>
  official?.releaseFingerprint
    ? { willMove: true, reason: 'The current Official is an ARES release.' }
    : {
        willMove: false,
        reason: official
          ? 'A teacher’s version is Official; waiting for the subject-grade administrator.'
          : 'No Official version; waiting for the subject-grade administrator.',
      }
/** Canonical ordering makes file picker, archive and object-key order irrelevant; content is bound too. */
export function previewToken(
  preview: OfficialPreview[],
  planUpdate: PlanUpdate = 'add-version',
  newPlans: readonly unknown[] = [],
): string {
  return sha256(
    canonicalJson([
      planUpdate,
      [...preview].sort((a, b) => a.file.localeCompare(b.file) || a.plan - b.plan),
      ...(newPlans.length ? [newPlans] : []),
    ]),
  )
}

/**
 * The one gate on moving Official, used by pre-flight and again under the write locks: a move needs
 * the token of exactly these decisions, and a supplied token must still match even if nothing moves.
 */
export const confirmationRequired = (
  preview: OfficialPreview[],
  confirmOfficial?: string,
  planUpdate?: PlanUpdate,
  newPlans?: readonly unknown[],
) =>
  confirmOfficial !== previewToken(preview, planUpdate, newPlans) &&
  (confirmOfficial !== undefined || preview.some((p) => p.willMove || p.retirement))
