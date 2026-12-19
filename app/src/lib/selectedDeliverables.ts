/**
 * The lesson page's document strip for the version it shows (issue 963). The version list leaves out
 * the two optional groups the strip is decided from, so they are read here for the one selected
 * version, with the caller's access.
 */
import type { Payload } from 'payload'
import { redirect } from 'next/navigation'

import { versionDeliverables } from '../generator/adapter'
import type { DeliverableTag } from '../generator/deliverables'
import type { User } from '../payload-types'
import { findReadableVersion } from './readBundle'

type SearchParams = Record<string, string | string[] | undefined>

/** The lesson page's own address, with the query it was opened with. */
export function lessonPageHref(planId: number, searchParams: SearchParams): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(searchParams)) {
    for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
      query.append(key, one)
    }
  }
  const qs = query.toString()
  return `/lessons/${planId}${qs ? `?${qs}` : ''}`
}

/**
 * Which documents the selected version's export will contain.
 *
 * ⚑ The two groups are read WHOLE: `versionDeliverables` cleans them, and `clean()` drops row ids, so
 * a narrower projection would empty every row and hide the buttons.
 *
 * The version was in the caller's version list a moment ago. If they cannot read it now, it changed
 * in between: another version was made Official (a Teacher reads only the Official), or it was
 * deleted. The page then loads again (`pageHref`), so it chooses from a fresh list: the new Official,
 * or "This version is no longer available" for a version named in the address.
 */
export async function selectedVersionDeliverables(
  payload: Payload,
  { versionId, user, pageHref }: { versionId: number; user: User; pageHref: string },
): Promise<DeliverableTag[]> {
  const groups = await findReadableVersion(payload, {
    id: versionId,
    user,
    select: { finalExplanation: true, summaryTable: true },
  })
  if (!groups) redirect(pageHref)
  return versionDeliverables(groups)
}
