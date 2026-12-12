/** Delete-proof ancestry for Combine versions (SPEC §6). */
import type { PayloadRequest } from 'payload'

import type { LessonBundleVersion, User } from '../../payload-types'
import { relId } from '../relId'
import { compareVersionOrder } from '../semver'
import { MAX_LINEAGE } from './lineage'

/** Round, then numeric version first (issue 770: a replaced plan's new 1.0.0 is newer than every
 *  number of the round before); timestamp and id make the ordering deterministic even for damaged
 *  data. */
export function newestAncestor<
  T extends { id: number; round?: number | null; semver?: string | null; createdAt: string },
>(versions: T[]): T | null {
  return versions.reduce<T | null>((best, candidate) => {
    if (!best) return candidate
    const order =
      compareVersionOrder(candidate, best) ||
      Date.parse(candidate.createdAt) - Date.parse(best.createdAt) ||
      candidate.id - best.id
    return order > 0 ? candidate : best
  }, null)
}

/**
 * The newest version both `a` and `b` descend from, or null for a two-way comparison.
 *
 * ⚑ A SYSTEM READ (issue 770). The caller has already read `a` and `b` with the person's own access;
 * the ancestor is found without it, so a REPLACED ancestor still counts. When an upload replaces a
 * plan, the old Official is hidden from everyone but Site administrators, yet it is exactly the
 * version a teacher's saved work and the new 1.0.0 share. Dropping it would turn every teacher's
 * Combine with the new Official into a two-way comparison where every difference is a choice.
 * A deleted ancestor is still absent, as before.
 */
export async function findCommonAncestor(
  req: PayloadRequest,
  _user: User,
  a: LessonBundleVersion,
  b: LessonBundleVersion,
): Promise<LessonBundleVersion | null> {
  // A full window may have lost ancestors. A retained overlap alone does not prove that it is
  // the newest common ancestor, especially after both-parent combines. Use safe two-way comparison
  // rather than silently selecting an older base. Exact-cap histories are conservative too.
  if ((a.lineage?.length ?? 0) >= MAX_LINEAGE || (b.lineage?.length ?? 0) >= MAX_LINEAGE)
    return null
  const onA = new Set([a.id, ...(a.lineage ?? [])])
  const common = [b.id, ...(b.lineage ?? [])].filter((id) => onA.has(id))
  if (!common.length) return null
  const { docs } = await req.payload.find({
    collection: 'lesson-bundle-versions',
    where: { and: [{ id: { in: common } }, { lessonPlan: { equals: relId(a.lessonPlan) } }] },
    depth: 0,
    pagination: false,
    select: { round: true, semver: true, createdAt: true },
    overrideAccess: true,
    req,
  })
  const newest = newestAncestor(docs)
  if (!newest) return null
  // A version deleted since the query above is a two-way comparison, not an error.
  return (await req.payload.findByID({
    collection: 'lesson-bundle-versions',
    id: newest.id,
    depth: 0,
    overrideAccess: true,
    disableErrors: true,
    req,
  })) as LessonBundleVersion | null
}
