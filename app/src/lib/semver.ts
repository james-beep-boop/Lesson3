/**
 * Minimal semver bump (SPEC §6). Mirrors the helper inside `hooks/bundleIntegrity.ts`; lives here so
 * the version fork endpoint can reuse it without importing the bundle-integrity module.
 */
import { sql } from '@payloadcms/db-postgres'
import type { Payload, PayloadRequest } from 'payload'

import { rowsOf, txDb } from './txDb'
import { planSeries, type VersionSeries } from './versionSeries'

const bumpSemver = (
  current: string | null | undefined,
  bump: 'major' | 'minor' | 'patch' = 'patch',
): string => {
  const [major = 1, minor = 0, patch = 0] = (current ?? '1.0.0').split('.').map(Number)
  switch (bump) {
    case 'major':
      return `${major + 1}.0.0`
    case 'minor':
      return `${major}.${minor + 1}.0`
    default:
      return `${major}.${minor}.${patch + 1}`
  }
}

const parseSemver = (s: string | null | undefined): [number, number, number] => {
  const [major = 0, minor = 0, patch = 0] = (s ?? '0.0.0').split('.').map((n) => Number(n) || 0)
  return [major, minor, patch]
}

/** Order two semvers: <0 if a<b, >0 if a>b, 0 if equal. Numeric per component (not lexical). */
export const compareSemver = (a: string, b: string): number => {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i]
  return 0
}

/**
 * Order two versions of one plan or presentation: by round first (issue 770: a replaced plan starts
 * again at 1.0.0 in a newer round, and that 1.0.0 is newer than every number of the round before),
 * then by number. A missing round is round 1, as for every row made before rounds existed.
 */
export const compareVersionOrder = (
  a: { round?: number | null; semver?: string | null },
  b: { round?: number | null; semver?: string | null },
): number =>
  (a.round ?? 1) - (b.round ?? 1) || compareSemver(a.semver ?? '0.0.0', b.semver ?? '0.0.0')

/**
 * True ONLY for the unique `(lessonPlan, round, semver)` index violation (`series.semverIndex`) — the
 * one race the endpoint retries: two concurrent `save-as-new` calls on the same plan can both compute
 * the same next patch before either commits, and the loser hits this. Retrying recomputes the semver
 * against freshly-committed state instead of surfacing a 500. Deliberately NARROW: any OTHER
 * uniqueness failure (a real bug) must surface immediately, not be masked by retries. Postgres reports
 * SQLSTATE `23505` and names the constraint both on the error's `constraint` field and inside the
 * message; drizzle wraps the pg error, so we check the error and its `cause`, and match the index
 * name (not a bare `23505`).
 */
export function isSemverConflict(e: unknown, series: VersionSeries = planSeries): boolean {
  const err = e as {
    constraint?: string
    message?: string
    cause?: { constraint?: string; message?: string }
  }
  if ((err?.constraint ?? err?.cause?.constraint) === series.semverIndex) return true
  const msg = `${err?.message ?? ''} ${err?.cause?.message ?? ''}`
  return msg.toLowerCase().includes(series.semverIndex.toLowerCase())
}

/**
 * Next free PATCH in one round of a plan: (max existing semver in that round) + 1 patch. So two forks
 * of `1.0.0` yield `1.0.1` then `1.0.2` — never a duplicate (the old code blindly patch-bumped the
 * SOURCE, so both forks of 1.0.0 produced 1.0.1). The unique `(lessonPlan, round, semver)` index is the
 * concurrency backstop for two forks that race before either is persisted.
 *
 * `round` is the round of the version the save starts from (issue 770): after a replace, the new
 * 1.0.0's first edit is 1.0.1 even if the older round already used 1.0.1, and a save from a version
 * of the older round continues that round's numbers. Omitted, it is the parent's current round.
 */
export async function nextSemverForPlan(
  payload: Payload,
  planId: number | string,
  req?: Partial<PayloadRequest>,
  series: VersionSeries = planSeries,
  round?: number,
): Promise<string> {
  return nextSemverForPlanBumped(payload, planId, 'patch', req, series, round)
}

/**
 * Next free MAJOR in the plan's current round: (max existing semver there) bumped major — `2.3.1` →
 * `3.0.0`. Used by re-ingest (SPEC §7): a re-uploaded sub-strand attaches to its existing plan as the
 * next major version. Shares the max-semver scan + unique-index backstop with the patch path.
 */
export async function nextMajorForPlan(
  payload: Payload,
  planId: number | string,
  req?: Partial<PayloadRequest>,
): Promise<string> {
  return nextSemverForPlanBumped(payload, planId, 'major', req)
}

/** The parent's current round (issue 770); 1 for a row made before rounds existed. */
async function currentRound(
  payload: Payload,
  parentId: number | string,
  req?: Partial<PayloadRequest>,
  series: VersionSeries = planSeries,
): Promise<number> {
  const parent = (await payload.findByID({
    collection: series.parent,
    id: parentId,
    depth: 0,
    select: { round: true },
    overrideAccess: true,
    req,
  })) as { round?: number | null }
  return parent.round ?? 1
}

/**
 * The numbers of this round's versions that are held in Recently deleted. They count as taken, so that a
 * deleted top version's number is not given to the next save: a restore would then bring back a second
 * version with it, and a note written on the first could not be told from the second (issue 1299, R2).
 * Once such a hold is purged its number is free again, and the note on it is then `version_gone`.
 */
async function heldSemvers(
  payload: Payload,
  planId: number | string,
  inRound: number,
  series: VersionSeries,
  req?: Partial<PayloadRequest>,
): Promise<string[]> {
  const db = await txDb({ payload, transactionID: req?.transactionID })
  const member = sql`snapshot -> ${series.versions}::text -> 0`
  const rows = rowsOf(
    await db.execute(sql`
      SELECT ${member} ->> 'semver' AS semver FROM recently_deleted
      WHERE kind = ${series.versions}
        AND ${member} ->> ${series.parentKey}::text = ${String(planId)}
        AND COALESCE(${member} ->> 'round', '1')::int = ${inRound}
    `),
  ) as { semver: string | null }[]
  return rows.flatMap(({ semver }) => (semver ? [semver] : []))
}

async function nextSemverForPlanBumped(
  payload: Payload,
  planId: number | string,
  bump: 'major' | 'minor' | 'patch',
  req?: Partial<PayloadRequest>,
  series: VersionSeries = planSeries,
  round?: number,
): Promise<string> {
  const inRound = round ?? (await currentRound(payload, planId, req, series))
  const { docs } = await payload.find({
    collection: series.versions,
    where: { [series.parentKey]: { equals: planId }, round: { equals: inRound } },
    depth: 0,
    pagination: false,
    // Only the semver column — without this, every save-as-new (and each conflict retry) loads the
    // FULL content of every retained version of the plan (audit 2026-07-04).
    select: { semver: true },
    overrideAccess: true,
    req,
  })
  const held = await heldSemvers(payload, planId, inRound, series, req)
  return nextSemverFrom(
    [...docs.map((d) => (d as { semver?: string | null }).semver), ...held],
    bump,
  )
}

/** (max of these semvers) bumped — the pure half of `nextSemverForPlanBumped`, for loaded history. */
export function nextSemverFrom(
  semvers: (string | null | undefined)[],
  bump: 'major' | 'minor' | 'patch',
): string {
  const max = semvers.reduce<string>(
    (acc, s) => (compareSemver(s ?? '0.0.0', acc) > 0 ? (s ?? '0.0.0') : acc),
    '0.0.0',
  )
  return bumpSemver(max, bump)
}
