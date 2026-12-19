/**
 * The lesson page's one read of the version it shows (issues 963, 1015). The version list leaves out
 * the version's content, so everything the page uses from the selected version is read here, once,
 * with the caller's access: the two optional groups the document strip is decided from, the lesson
 * layout presentations and supporting files attach to, and the "Details" values.
 */
import type { Payload } from 'payload'
import { redirect } from 'next/navigation'

import { versionDeliverables } from '../generator/adapter'
import type { DeliverableTag } from '../generator/deliverables'
import type { User } from '../payload-types'
import { lessonAttachmentSelect } from './derivedLessonEffects'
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
 * Every field the lesson page reads from the selected version.
 *
 * ⚑ The two groups are read WHOLE: `versionDeliverables` cleans them, and `clean()` drops row ids, so
 * a narrower projection would empty every row and hide the buttons.
 */
export const selectedVersionSelect = {
  finalExplanation: true,
  summaryTable: true,
  ...lessonAttachmentSelect,
  meta: { substrand_id: true },
  author: true,
  sourceVersion: true,
  createdAt: true,
  updatedAt: true,
} as const

/**
 * The selected version, and which documents its export will contain.
 *
 * The version was in the caller's version list a moment ago. If they cannot read it now, it changed
 * in between: another version was made Official (a Teacher reads only the Official), or it was
 * deleted. The page then loads again (`pageHref`), so it chooses from a fresh list: the new Official,
 * or "This version is no longer available" for a version named in the address.
 */
export async function readSelectedVersion(
  payload: Payload,
  { versionId, user, pageHref }: { versionId: number; user: User; pageHref: string },
) {
  const version = await findReadableVersion(payload, {
    id: versionId,
    user,
    select: selectedVersionSelect,
  })
  if (!version) redirect(pageHref)
  const deliverables: DeliverableTag[] = versionDeliverables(version)
  return { version, deliverables }
}
